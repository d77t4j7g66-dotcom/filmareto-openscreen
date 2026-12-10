// Which DTW alignment heads to load for the model file the helper is given.
//
// whisper.cpp times words with the cross-attention of a few decoder heads, and
// which heads carry the alignment is a property of the trained model: it ships
// one list per model (WHISPER_AHEADS_SMALL, _MEDIUM, ...). The helper used to
// hard-code SMALL's list. The library only refuses heads that lie outside the
// model, so on the 24-layer medium model SMALL's heads loaded without a word
// and aligned on the wrong ones: measured on a Greek clip, the median word start
// came out 89 ms early against 24 ms for the small model, a phrase start 364 ms
// early. Greek has no CTC aligner, so those are the times the user gets.
//
// The model says what it is. A GGML whisper file opens with the magic and eleven
// int32 hyper-parameters, and whisper.cpp itself types a model from them. This
// reads the same bytes before the context is created and maps the shape to the
// preset. A shape that is not exactly one of whisper's own keeps SMALL, which is
// what the helper always used, so no model that loaded before stops loading, and
// a preset is only ever picked for a model whose layers and heads hold it.
//
// Plain standard C++20 and the enum from whisper.h, nothing else: the header is
// included by main.cpp and by tests/dtw_preset_test.cpp, which builds without
// whisper or ggml linked in.

#pragma once

#include "whisper.h"

#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>

namespace osc {

// The four hyper-parameters of a whisper GGML header that tell the models apart.
struct WhisperHparams {
	int32_t n_vocab       = 0;
	int32_t n_audio_layer = 0;
	int32_t n_text_layer  = 0;
	int32_t n_mels        = 0;
};

struct DtwPick {
	whisper_alignment_heads_preset preset = WHISPER_AHEADS_SMALL;
	std::string name   = "SMALL";
	std::string reason;  // for the log line
};

namespace detail {

inline DtwPick pick(whisper_alignment_heads_preset preset, const char* name, const WhisperHparams& hp,
                    const char* note = "") {
	return {preset, name,
	        "model header: " + std::to_string(hp.n_audio_layer) + " encoder / " +
	            std::to_string(hp.n_text_layer) + " decoder layers, " + std::to_string(hp.n_vocab) +
	            " tokens, " + std::to_string(hp.n_mels) + " mel bins" + note};
}

inline DtwPick fallback(const std::string& why) {
	return {WHISPER_AHEADS_SMALL, "SMALL", "fallback: " + why};
}

}  // namespace detail

// The preset for a model of this shape, or SMALL (the helper's long-standing
// choice) when the shape is not one of whisper's own.
inline DtwPick pick_dtw_preset(const WhisperHparams& hp) {
	using detail::pick;
	// Multilingual models have 51865 tokens, English-only ones 51864. Both have 80
	// mel bins and a decoder as deep as the encoder. whisper.cpp itself types a
	// model by the encoder's layers: tiny 4, base 6, small 12, medium 24, large 32.
	const bool multilingual = hp.n_vocab == 51865;
	const bool english_only = hp.n_vocab == 51864;
	if ((multilingual || english_only) && hp.n_mels == 80 && hp.n_audio_layer == hp.n_text_layer) {
		switch (hp.n_audio_layer) {
			case 4:  return english_only ? pick(WHISPER_AHEADS_TINY_EN, "TINY_EN", hp)
			                             : pick(WHISPER_AHEADS_TINY, "TINY", hp);
			case 6:  return english_only ? pick(WHISPER_AHEADS_BASE_EN, "BASE_EN", hp)
			                             : pick(WHISPER_AHEADS_BASE, "BASE", hp);
			case 12: return english_only ? pick(WHISPER_AHEADS_SMALL_EN, "SMALL_EN", hp)
			                             : pick(WHISPER_AHEADS_SMALL, "SMALL", hp);
			case 24: return english_only ? pick(WHISPER_AHEADS_MEDIUM_EN, "MEDIUM_EN", hp)
			                             : pick(WHISPER_AHEADS_MEDIUM, "MEDIUM", hp);
			case 32:
				// large-v1 and large-v2 share this header; v2 is the one in use.
				if (multilingual)
					return pick(WHISPER_AHEADS_LARGE_V2, "LARGE_V2", hp, " (large-v1 shares it; v2 heads used)");
				break;
			default: break;
		}
	}
	// large-v3 has 128 mel bins and one more token; its turbo variant keeps the
	// 32-layer encoder and cuts the decoder to 4 layers.
	if (hp.n_vocab == 51866 && hp.n_mels == 128 && hp.n_audio_layer == 32) {
		if (hp.n_text_layer == 32) return pick(WHISPER_AHEADS_LARGE_V3, "LARGE_V3", hp);
		if (hp.n_text_layer == 4)  return pick(WHISPER_AHEADS_LARGE_V3_TURBO, "LARGE_V3_TURBO", hp);
	}
	return detail::fallback("header shape " + std::to_string(hp.n_audio_layer) + "/" +
	                        std::to_string(hp.n_text_layer) + " layers, " + std::to_string(hp.n_vocab) +
	                        " tokens, " + std::to_string(hp.n_mels) + " mel bins is not a known whisper model");
}

// Reads the hyper-parameters from the head of a whisper GGML file, as
// whisper_model_load does: the magic, then n_vocab, n_audio_ctx, n_audio_state,
// n_audio_head, n_audio_layer, n_text_ctx, n_text_state, n_text_head,
// n_text_layer, n_mels, ftype (int32 each, host byte order). False when the file
// cannot be opened or read, or is not a GGML file.
inline bool read_whisper_hparams(const std::string& path, WhisperHparams& out) {
	try {
		// The path is UTF-8, the way the app passes it (whisper.cpp converts it the
		// same way before opening on Windows).
		const std::filesystem::path p(std::u8string(reinterpret_cast<const char8_t*>(path.data()), path.size()));
		std::ifstream f(p, std::ios::binary);
		int32_t v[12] = {};  // magic, then eleven hyper-parameters
		if (!f.read(reinterpret_cast<char*>(v), sizeof(v))) return false;
		constexpr int32_t kGgmlMagic = 0x67676d6c;  // GGML_FILE_MAGIC: "ggml"
		if (v[0] != kGgmlMagic) return false;
		out.n_vocab       = v[1];
		out.n_audio_layer = v[5];
		out.n_text_layer  = v[9];
		out.n_mels        = v[10];
		return true;
	} catch (...) {
		return false;  // a path the filesystem layer rejects: leave it to whisper to say so
	}
}

// The preset for the model file at `path`; SMALL when the header cannot be read.
inline DtwPick pick_dtw_preset_for_model(const std::string& path) {
	WhisperHparams hp;
	if (!read_whisper_hparams(path, hp)) return detail::fallback("model header unreadable");
	return pick_dtw_preset(hp);
}

}  // namespace osc
