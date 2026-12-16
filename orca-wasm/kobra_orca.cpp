// kobra-orca: piccolo programma che usa il motore di OrcaSlicer (libslic3r) senza interfaccia grafica.
//
// Uso 1 (prove):   kobra-orca <config.json> <modello.stl|.3mf|.obj> <uscita.gcode>
// Uso 2 (app):     kobra-orca --job <job.json>
//
// job.json:
// { "config": "/c.json", "out": "/o.gcode", "filaments": 2, "colors": ["#FF0000","#FFFFFF"],
//   "adaptive": 0.5,                    // facoltativo: strati variabili (0 = più fini … 1 = più veloci)
//   "objects": [ { "volumes": [ { "file": "/v0.stl", "extruder": 1, "modifier": false } ] } ] }
// I triangoli sono già nella posizione finale sul piano (coordinate della stampante, mm).
// config.json è un profilo Orca "piatto" (stampante + processo + filamento già uniti).
#include "libslic3r/libslic3r.h"
#include "libslic3r/Config.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/Slicing.hpp"
#include "libslic3r/TriangleMesh.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/log/core.hpp>
#include <boost/log/trivial.hpp>
#include <boost/log/expressions.hpp>
#include "nlohmann/json.hpp"
#include <tbb/global_control.h>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <memory>
#include <thread>

#include <pthread.h>
// In WebAssembly i thread non hanno un nome: Orca lo imposta solo per il debug.
extern "C" int pthread_setname_np(pthread_t, const char *) { return 0; }

using namespace Slic3r;

static DynamicPrintConfig load_config(const std::string &path)
{
    DynamicPrintConfig config;
    config.apply(FullPrintConfig::defaults());
    std::map<std::string, std::string> kv;
    std::string reason;
    config.load_from_json(path, ForwardCompatibilitySubstitutionRule::Enable, kv, reason);
    if (!reason.empty()) throw Slic3r::RuntimeError("profilo non valido: " + reason);
    return config;
}

// Più filamenti (colori dell'ACE): ogni impostazione "per filamento" deve avere un valore per ciascuno.
static void set_filament_count(DynamicPrintConfig &config, size_t n, const std::vector<std::string> &colors)
{
    std::vector<std::string> keys = Preset::filament_options();
    for (const char *k : { "filament_colour", "filament_map", "filament_settings_id", "filament_ids", "filament_self_index",
                           "filament_multi_colour", "filament_colour_type" })
        keys.emplace_back(k);
    for (const std::string &k : keys) {
        ConfigOption *opt = config.optptr(k, false);
        if (opt == nullptr || !opt->is_vector()) continue;
        auto *vec = static_cast<ConfigOptionVectorBase *>(opt);
        if (vec->size() == 0 || vec->size() == n) continue;
        vec->resize(n);
    }
    if (auto *c = config.option<ConfigOptionStrings>("filament_colour", true)) {
        c->values.resize(n, "#FFFFFF");
        for (size_t i = 0; i < n && i < colors.size(); ++i) c->values[i] = colors[i];
    }
    if (auto *si = config.option<ConfigOptionInts>("filament_self_index")) {
        si->values.resize(n);
        for (size_t i = 0; i < n; ++i) si->values[i] = int(i + 1);
    }
    // Il taglio e lo spurgo li fa il firmware della Kobra X (blocco ; FLUSH_START … ; FLUSH_END del profilo Anycubic):
    // nella torre resta solo il piccolo volume di innesco.
    if (n > 1) {
        config.set_key_value("flush_volumes_matrix", new ConfigOptionFloats(std::vector<double>(n * n, 0.)));
        config.set_key_value("flush_volumes_vector", new ConfigOptionFloats(std::vector<double>(2 * n, 0.)));
    }
}

// Posiziona la torre di spurgo in un angolo libero del piano (o la toglie se non c'è posto).
static void place_wipe_tower(DynamicPrintConfig &config, const Model &model, size_t filaments)
{
    if (filaments < 2 || !config.opt_bool("enable_prime_tower")) return;
    BoundingBoxf bed;
    for (const Vec2d &p : config.option<ConfigOptionPoints>("printable_area")->values) bed.merge(p);
    BoundingBoxf3 bb3 = model.bounding_box_exact();
    BoundingBoxf obj(Vec2d(bb3.min.x(), bb3.min.y()), Vec2d(bb3.max.x(), bb3.max.y()));
    const double w = config.opt_float("prime_tower_width") + 2. * config.opt_float("prime_tower_brim_width") + 12.;
    const double d = 70.;   // la profondità vera si conosce solo dopo: ne tengo abbastanza
    const double m = 8.;
    const Vec2d cands[] = { { bed.max.x() - m - w, bed.max.y() - m - d }, { bed.min.x() + m, bed.max.y() - m - d },
                            { bed.max.x() - m - w, bed.min.y() + m },     { bed.min.x() + m, bed.min.y() + m } };
    double best = -1.; Vec2d pos;
    for (const Vec2d &c : cands) {
        BoundingBoxf t(c, c + Vec2d(w, d));
        const bool hit = !(t.max.x() + 5 < obj.min.x() || t.min.x() - 5 > obj.max.x() || t.max.y() + 5 < obj.min.y() || t.min.y() - 5 > obj.max.y());
        if (hit) continue;
        const double dist = (t.center() - obj.center()).norm();
        if (dist > best) { best = dist; pos = c; }
    }
    if (best < 0) {
        std::printf("NOTE torre di spurgo tolta: il piano è pieno\n");
        config.set_key_value("enable_prime_tower", new ConfigOptionBool(false));
        return;
    }
    // Orca posiziona la torre dall'angolo in basso a sinistra; lascio 6 mm per il bordo
    config.set_key_value("wipe_tower_x", new ConfigOptionFloats({ pos.x() + 6. }));
    config.set_key_value("wipe_tower_y", new ConfigOptionFloats({ pos.y() + 6. }));
}

static int run(DynamicPrintConfig &config, Model &model, const std::string &out, double adaptive, size_t filaments,
               const std::chrono::steady_clock::time_point &t0)
{
    config.normalize_fdm();
    place_wipe_tower(config, model, filaments);

    Print print;
    print.set_status_callback([](const PrintBase::SlicingStatus &s) {
        if (s.percent >= 0) std::printf("PROGRESS %d %s\n", s.percent, s.text.c_str());
        std::fflush(stdout);
    });
    print.apply(model, config);
    if (adaptive >= 0.) {
        // strati variabili: sottili dove la forma cambia, spessi dove è dritta (come "Adattivo" in Orca)
        for (ModelObject *o : model.objects) {
            SlicingParameters sp = PrintObject::slicing_parameters(config, *o, float(o->max_z()), print.shrinkage_compensation());
            std::vector<double> prof = layer_height_profile_adaptive(sp, *o, float(adaptive));
            prof = smooth_height_profile(prof, sp, HeightProfileSmoothingParams(5, false));
            o->layer_height_profile.set(prof);
        }
        print.apply(model, config);
    }
    std::vector<StringObjectException> warnings;
    StringObjectException err = print.validate(&warnings);
    if (!err.string.empty()) {
        std::printf("ERROR %s\n", err.string.c_str());
        std::fflush(stdout);
        return 5;
    }
    for (const auto &w : warnings) if (!w.string.empty()) std::printf("WARNING %s\n", w.string.c_str());
    print.process();
    GCodeProcessorResult result;
    print.export_gcode(out, &result, nullptr);
    const double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    size_t layers = 0;
    for (const PrintObject *po : print.objects()) layers = std::max(layers, po->layers().size());
    std::printf("DONE tempo_slicing=%.2fs tempo_stampa=%.0fs layer=%zu\n", secs, result.print_statistics.modes[0].time, layers);
    std::fflush(stdout);
    return 0;
}

static int run_job(const std::string &job_path, const std::chrono::steady_clock::time_point &t0)
{
    nlohmann::json job;
    { std::ifstream f(job_path); f >> job; }
    DynamicPrintConfig config = load_config(job.at("config").get<std::string>());
    const size_t filaments = std::max<size_t>(1, job.value("filaments", 1));
    std::vector<std::string> colors;
    if (job.contains("colors")) for (const auto &c : job["colors"]) colors.push_back(c.get<std::string>());
    set_filament_count(config, filaments, colors);

    Model model;
    for (const auto &jo : job.at("objects")) {
        ModelObject *obj = model.add_object();
        obj->name = jo.value("name", std::string("modello"));
        obj->config.set("extruder", 1);
        bool has_part = false;
        for (const auto &jv : jo.at("volumes")) {
            TriangleMesh mesh;
            const std::string file = jv.at("file").get<std::string>();
            if (!mesh.ReadSTLFile(file.c_str(), true) || mesh.empty()) continue;
            const bool modifier = jv.value("modifier", false);
            ModelVolume *v = obj->add_volume(std::move(mesh), modifier ? ModelVolumeType::PARAMETER_MODIFIER : ModelVolumeType::MODEL_PART, false);
            v->name = file;
            const int ex = std::max(1, std::min<int>(int(filaments), jv.value("extruder", 1)));
            v->config.set("extruder", ex);
            has_part |= !modifier;
        }
        if (!has_part) { model.delete_object(obj); continue; }
        // Orca stampa ogni oggetto nella posizione della sua "istanza", non dove stanno i triangoli:
        // porto i triangoli attorno all'origine e metto la posizione sul piano nell'istanza.
        const BoundingBoxf3 bb = obj->raw_mesh_bounding_box();
        const Vec3d c(bb.center().x(), bb.center().y(), 0.);
        for (ModelVolume *v : obj->volumes) v->translate(-c);
        obj->invalidate_bounding_box();
        ModelInstance *inst = obj->add_instance();
        inst->set_offset(c);
        obj->invalidate_bounding_box();
    }
    if (model.objects.empty()) { std::printf("ERROR modello vuoto\n"); return 4; }
    const double adaptive = job.contains("adaptive") && !job["adaptive"].is_null() ? job["adaptive"].get<double>() : -1.;
    return run(config, model, job.at("out").get<std::string>(), adaptive, filaments, t0);
}

int main(int argc, char **argv)
{
    boost::log::core::get()->set_filter(boost::log::trivial::severity >= boost::log::trivial::warning);
#ifdef KOBRA_SINGLE_THREAD
    // versione senza thread (WebView che non permettono la memoria condivisa, es. iPhone): TBB usa solo il filo principale
    tbb::global_control threads(tbb::global_control::max_allowed_parallelism, 1);
#else
    // tanti thread quanti ne prepara la pagina (al massimo 6): oltre, resterebbero fermi ad aspettare
    tbb::global_control threads(tbb::global_control::max_allowed_parallelism,
                                std::max(1u, std::min(6u, std::thread::hardware_concurrency())));
#endif
    const auto t0 = std::chrono::steady_clock::now();
    try {
        if (argc >= 3 && std::string(argv[1]) == "--job") return run_job(argv[2], t0);
        if (argc < 4) {
            std::fprintf(stderr, "uso: %s config.json modello out.gcode  |  %s --job job.json\n", argv[0], argv[0]);
            return 2;
        }
        DynamicPrintConfig config = load_config(argv[1]);
        Model model = Model::read_from_file(argv[2], nullptr, nullptr, LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances);
        if (model.objects.empty()) { std::fprintf(stderr, "modello vuoto\n"); return 4; }
        model.add_default_instances();
        BoundingBoxf bed;
        for (const Vec2d &p : config.option<ConfigOptionPoints>("printable_area")->values) bed.merge(p);
        model.center_instances_around_point(bed.center());
        for (ModelObject *o : model.objects) o->ensure_on_bed();
        return run(config, model, argv[3], -1., 1, t0);
    } catch (const std::exception &e) {
        std::printf("ERROR %s\n", e.what());
        std::fflush(stdout);
        return 1;
    }
}
