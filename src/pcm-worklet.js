class PcmTapProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length || !channels[0]?.length) return true;

    const frames = channels[0].length;
    const mono = new Float32Array(frames);
    const n = channels.length;
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < n; c++) sum += channels[c][i] || 0;
      mono[i] = sum / n;
    }
    this.port.postMessage(mono, [mono.buffer]);
    return true;
  }
}

registerProcessor("pcm-tap", PcmTapProcessor);
