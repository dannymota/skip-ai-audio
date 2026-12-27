`aasist-l.onnx` is the AASIST-L anti-spoofing checkpoint exported by
[SpeechAntiSpoofingBenchmarks/AASIST-L](https://huggingface.co/SpeechAntiSpoofingBenchmarks/AASIST-L),
derived from [clovaai/aasist](https://github.com/clovaai/aasist) (MIT).

`silero_vad.onnx` is Silero VAD v5
([snakers4/silero-vad](https://github.com/snakers4/silero-vad), MIT).

ONNX Runtime Web (`onnxruntime-web`) is MIT-licensed from Microsoft.

AASIST-L scores a 16 kHz waveform; higher bona-fide logit means more likely real speech.
In-the-wild equal-error rate is much higher than ASVspoof 2019. Thresholds are tunable
in the extension settings.
