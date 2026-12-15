// kobra-orca: piccolo programma che usa il motore di OrcaSlicer (libslic3r) senza interfaccia grafica.
// Uso: kobra-orca <config.json> <modello.stl|.3mf|.obj> <uscita.gcode>
// config.json è un profilo Orca "piatto" (stampante + processo + filamento già uniti).
#include "libslic3r/libslic3r.h"
#include "libslic3r/Config.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/log/core.hpp>
#include <boost/log/trivial.hpp>
#include <boost/log/expressions.hpp>
#include <chrono>
#include <cstdio>
#include <iostream>

#include <pthread.h>
// In WebAssembly i thread non hanno un nome: Orca lo imposta solo per il debug.
extern "C" int pthread_setname_np(pthread_t, const char *) { return 0; }

using namespace Slic3r;

int main(int argc, char **argv)
{
    if (argc < 4) {
        std::fprintf(stderr, "uso: %s config.json modello out.gcode\n", argv[0]);
        return 2;
    }
    boost::log::core::get()->set_filter(boost::log::trivial::severity >= boost::log::trivial::warning);
    const auto t0 = std::chrono::steady_clock::now();
    try {
        DynamicPrintConfig config;
        config.apply(FullPrintConfig::defaults());
        std::map<std::string, std::string> kv;
        std::string reason;
        config.load_from_json(argv[1], ForwardCompatibilitySubstitutionRule::Enable, kv, reason);
        if (!reason.empty()) {
            std::fprintf(stderr, "profilo non valido: %s\n", reason.c_str());
            return 3;
        }
        config.normalize_fdm();

        Model model = Model::read_from_file(argv[2], nullptr, nullptr, LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances);
        if (model.objects.empty()) {
            std::fprintf(stderr, "modello vuoto\n");
            return 4;
        }
        model.add_default_instances();
        BoundingBoxf bed;
        for (const Vec2d &p : config.option<ConfigOptionPoints>("printable_area")->values) bed.merge(p);
        model.center_instances_around_point(bed.center());
        for (ModelObject *o : model.objects) o->ensure_on_bed();

        Print print;
        print.set_status_callback([](const PrintBase::SlicingStatus &s) {
            if (s.percent >= 0) std::printf("PROGRESS %d %s\n", s.percent, s.text.c_str());
            std::fflush(stdout);
        });
        print.apply(model, config);
        std::vector<StringObjectException> warnings;
        StringObjectException err = print.validate(&warnings);
        if (!err.string.empty()) {
            std::fprintf(stderr, "errore: %s\n", err.string.c_str());
            return 5;
        }
        print.process();
        GCodeProcessorResult result;
        print.export_gcode(argv[3], &result, nullptr);
        const double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        std::printf("DONE tempo_slicing=%.2fs tempo_stampa=%.0fs layer=%zu\n", secs,
                    result.print_statistics.modes[0].time, print.objects().empty() ? 0 : print.objects().front()->layers().size());
    } catch (const std::exception &e) {
        std::fprintf(stderr, "errore: %s\n", e.what());
        return 1;
    }
    return 0;
}
