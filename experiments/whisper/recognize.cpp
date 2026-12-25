// One context per worker. Input is mono 16 kHz f32 PCM from the test harness.
#include "whisper.h"
#include <iostream>
#include <atomic>
#include <cstring>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#include <string>
#include <vector>

static whisper_context *ctx;
constexpr size_t limit = 122 * WHISPER_SAMPLE_RATE;

extern "C" int load(void *bytes, size_t size) {
    auto params = whisper_context_default_params();
#ifdef CLAWCUT_WEBGPU
    params.use_gpu = true;
#else
    params.use_gpu = false;
#endif
    ctx = whisper_init_from_buffer_with_params(bytes, size, params);
    return ctx != nullptr;
}

static std::string quote(const char *s) {
    std::string out = "\"";
    for (; *s; ++s) {
        if (*s == '"' || *s == '\\') out += '\\';
        out += static_cast<unsigned char>(*s) < 32 ? ' ' : *s;
    }
    return out + '"';
}

extern "C" const char *recognize(float *pcm, size_t samples) {
    if (!ctx || !samples || samples > limit) return nullptr;
    auto p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    p.n_threads = 4;
    p.language = "auto";
    p.no_context = true;
    p.print_progress = p.print_realtime = p.print_timestamps = false;
    // The experimental -ml 1 mode alone can split a word into multiple tokens.
    p.token_timestamps = true;
    p.max_len = 1;
    p.split_on_word = true;
    if (whisper_full(ctx, p, pcm, static_cast<int>(samples))) return nullptr;

    static std::string result;
    result = "[";
    for (int i = 0; i < whisper_full_n_segments(ctx); ++i) {
        if (i) result += ",";
        result += "{\"start\":" + std::to_string(10 * whisper_full_get_segment_t0(ctx, i))
                + ",\"end\":" + std::to_string(10 * whisper_full_get_segment_t1(ctx, i))
                + ",\"text\":" + quote(whisper_full_get_segment_text(ctx, i)) + "}";
    }
    result += "]";
    return result.c_str();
}

#ifndef __EMSCRIPTEN__
// whisper.cpp can continue on CPU if a requested GPU fails to initialize.
// Fail this specific probe so a CPU run is never reported as a GPU measurement.
static std::atomic<bool> gpu_failure{false};
static void log_message(ggml_log_level level, const char *text, void *) {
    if (level == GGML_LOG_LEVEL_ERROR && std::strstr(text, "whisper_backend_init_gpu")) {
        gpu_failure = true;
    }
    std::fputs(text, stderr);
}

static bool select_gpu(whisper_context_params &params, const std::string &backend) {
    const char *name = backend == "metal" ? "MTL" : backend == "cuda" ? "CUDA" : "Vulkan";
    int index = 0;
    for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
        auto dev = ggml_backend_dev_get(i);
        const auto type = ggml_backend_dev_type(dev);
        if (type != GGML_BACKEND_DEVICE_TYPE_GPU && type != GGML_BACKEND_DEVICE_TYPE_IGPU) continue;
        if (std::strcmp(ggml_backend_reg_name(ggml_backend_dev_backend_reg(dev)), name) == 0) {
            params.gpu_device = index;
            return true;
        }
        ++index;
    }
    return false;
}

int main(int argc, char **argv) {
    if (argc != 3) return 1;
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) return 4;
#endif
    const std::string backend = argv[2];
    if (backend != CLAWCUT_BACKEND) return 6;
    auto params = whisper_context_default_params();
    params.use_gpu = backend != "cpu";
    whisper_log_set(log_message, nullptr);
    if (params.use_gpu && !select_gpu(params, backend)) return 6;
    ctx = whisper_init_from_file_with_params(argv[1], params);
    if (!ctx || gpu_failure) return 2;
    std::cout << backend << std::endl;
    uint32_t size;
    while (std::cin.read(reinterpret_cast<char *>(&size), sizeof(size))) {
        if (!size || size > limit) return 3;
        std::vector<float> pcm(size);
        if (!std::cin.read(reinterpret_cast<char *>(pcm.data()), size * sizeof(float))) return 4;
        auto result = recognize(pcm.data(), size);
        if (!result) return 5;
        std::cout << result << std::endl;
    }
    whisper_free(ctx);
}
#endif
