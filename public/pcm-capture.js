// Forwards microphone samples to the page in ~85 ms batches; outputs silence.
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(4096)
    this.length = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (channel) {
      this.buffer.set(channel, this.length)
      this.length += channel.length
      if (this.length + channel.length > this.buffer.length) {
        this.port.postMessage(this.buffer.slice(0, this.length))
        this.length = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-capture', PcmCapture)
