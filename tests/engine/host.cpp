// Exercise the public header and the shared library together from C++.
#include "plotema.h"
#include <fstream>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>

int main(int argc, char **argv) {
    if (argc != 2 || plotema_abi() != 1) return 1;
    std::ifstream file(argv[1], std::ios::binary);
    const std::string story(std::istreambuf_iterator<char>{file}, {});
    if (story.empty()) return 1;
    std::unique_ptr<plotema_handle, decltype(&plotema_destroy)> session(
        plotema_create(), plotema_destroy);
    auto run = [&](uint32_t op, const std::string &input, const std::string &expected) {
        uint32_t length = 0;
        const auto *bytes = plotema_call(session.get(), op,
            reinterpret_cast<const uint8_t *>(input.data()),
            static_cast<uint32_t>(input.size()), &length);
        if (!bytes || length == 0) throw std::runtime_error("Missing reply");
        std::string reply(reinterpret_cast<const char *>(bytes), length);
        if (reply.find(expected) == std::string::npos)
            throw std::runtime_error("Unexpected reply for " + std::to_string(op));
        return reply;
    };
    const auto initial = run(PLOTEMA_OPEN, story, R"("sceneId":"quay")");
    run(PLOTEMA_STEP, R"({"choice":"cross"})", R"("code":"unavailable")");
    if (run(PLOTEMA_FRAME, "", R"("ok":true)") != initial) return 1;
    run(PLOTEMA_STEP, R"({"locale":"fr","choice":"light"})", "Traverser.");
    run(PLOTEMA_REIMPORT, story + "\n", R"("flags":["ready"])");
    run(PLOTEMA_STEP, R"({"choice":"cross"})", "Juste à temps.");
    run(PLOTEMA_SAVE, "", "plotema-save-1");
    if (run(PLOTEMA_RESTART, "", R"("sceneId":"quay")").empty()) return 1;
    std::cout << "ABI 1: independent C++ host completed the ferry route.\n";
}
