// Demand-driven capture. Compare the encoded frame before advancing the
// sequence. A viewer can then use clientSeq to skip unchanged responses.
export class Frames {
  constructor(stream = false) {
    this.stream = stream
  }
  #frame
  #pending
  #lastCheck = -Infinity
  #lastCapture = -Infinity
  #hotUntil = 0
  #movingUntil = 0
  #stamp
  #generation = 0
  #seq = 0
  get seq() {
    return this.#seq
  }
  interact(now = performance.now()) {
    this.#hotUntil = now + 1200
    this.#lastCheck = -Infinity
  }
  clear() {
    this.#generation++
    this.#frame = this.#stamp = this.#pending = undefined
    this.#lastCheck = this.#lastCapture = -Infinity
    this.#seq++
  }
  async read(check, capture, clientSeq, now = performance.now()) {
    const gen = this.#generation
    if (!this.#pending && now - this.#lastCheck >= (now < Math.max(this.#hotUntil, this.#movingUntil) ? 75 : 320)) {
      this.#pending = (async () => {
        const stamp = await check()
        if (gen !== this.#generation) throw Error('CONTROL_CHANGED')
        // Drain the event queue for streams. For still captures, also sample canvas and video periodically.
        if (
          this.stream ||
          !this.#frame ||
          stamp !== this.#stamp ||
          now < this.#hotUntil ||
          now - this.#lastCapture >= 2500
        ) {
          const jpeg = await capture(!this.#frame || stamp !== this.#stamp)
          if (gen !== this.#generation) throw Error('CONTROL_CHANGED')
          if (!jpeg && this.#frame) {
            this.#lastCheck = now
            this.#lastCapture = now
            return
          }
          if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8)
            throw Error('INVALID_FRAME')
          if (!this.#frame?.equals(jpeg)) {
            if (this.stream) this.#movingUntil = now + 900
            this.#frame = jpeg
            this.#seq++
          }
          this.#lastCapture = now
          this.#stamp = stamp
        }
        this.#lastCheck = now
      })().finally(() => {
        if (gen === this.#generation) this.#pending = undefined
      })
    }
    await this.#pending
    if (gen !== this.#generation) throw Error('CONTROL_CHANGED')
    return { seq: this.#seq, data: clientSeq === this.#seq ? null : this.#frame }
  }
}
