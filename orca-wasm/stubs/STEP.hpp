// Versione per WebAssembly: senza OpenCASCADE. L'import dei file STEP non è disponibile sul telefono.
#ifndef slic3r_Format_STEP_hpp_
#define slic3r_Format_STEP_hpp_
#include <boost/filesystem/path.hpp>
#include <atomic>
#include <functional>
#include <string>
#include <vector>

namespace Slic3r {
class TriangleMesh;
class Model;
class ModelObject;

const int LOAD_STEP_STAGE_READ_FILE          = 0;
const int LOAD_STEP_STAGE_GET_SOLID          = 1;
const int LOAD_STEP_STAGE_GET_MESH           = 2;
const int LOAD_STEP_STAGE_NUM                = 3;
const int LOAD_STEP_STAGE_UNIT_NUM           = 5;

typedef std::function<void(int load_stage, int current, int total, bool& cancel)> ImportStepProgressFn;
typedef std::function<void(bool isUtf8)> StepIsUtf8Fn;

extern bool load_step(const char *path, Model *model, bool& is_cancel, double linear_deflection = 0.003,
                      double angle_deflection = 0.5, bool isSplitCompound = false, ImportStepProgressFn proFn = nullptr,
                      StepIsUtf8Fn isUtf8Fn = nullptr, long& mesh_face_num = *(new long(-1)));

class StepPreProcessor {
public:
    bool preprocess(const char* path, std::string &output_path) { output_path = path; return false; }
    static bool isUtf8File(const char*) { return true; }
    static bool isUtf8(const std::string) { return true; }
};

class Step
{
public:
    enum class Step_Status { LOAD_SUCCESS, LOAD_ERROR, CANCEL, MESH_SUCCESS, MESH_ERROR };
    Step(boost::filesystem::path, ImportStepProgressFn = nullptr, StepIsUtf8Fn = nullptr) {}
    Step(std::string, ImportStepProgressFn = nullptr, StepIsUtf8Fn = nullptr) {}
    Step_Status load(bool = false) { return Step_Status::LOAD_ERROR; }
    void set_keep_original_names(bool keep) { m_keep_original_names = keep; }
    bool keep_original_names() const { return m_keep_original_names; }
    bool has_original_names() const { return false; }
    bool has_multi_body_compound() const { return false; }
    unsigned int get_triangle_num(double, double) { return 0; }
    unsigned int get_triangle_num_tbb(double, double) { return 0; }
    void clean_mesh_data() {}
    Step_Status mesh(Model*, bool&, bool, double = 0.003, double = 0.5, bool = false) { return Step_Status::MESH_ERROR; }
    std::atomic<bool> m_stop_mesh{false};
    void update_process(int, int, int, bool&) {}
private:
    bool m_keep_original_names = false;
};
} // namespace Slic3r
#endif
