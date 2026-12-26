// Single queue per Space. Decide ownership when a command reaches the
// front of the queue, never when the caller first submits the command.
export class SpaceControl {
  #tail = Promise.resolve()
  #owner = 'agent'
  #epoch = 0
  get owner() {
    return this.#owner
  }
  get epoch() {
    return this.#epoch
  }

  #enqueue(action) {
    const result = this.#tail.then(action)
    this.#tail = result.catch(() => {})
    return result
  }

  run(actor, work) {
    const epoch = this.#epoch
    return this.#enqueue(async () => {
      if (
        epoch !== this.#epoch ||
        this.#owner === 'mac' ||
        this.#owner === 'closed' ||
        (actor !== 'viewer' && actor !== this.#owner)
      )
        throw Error('CONTROL_CHANGED')
      const result = await work()
      if (epoch !== this.#epoch) throw Error('CONTROL_CHANGED')
      return result
    })
  }

  transfer(from, to, refresh) {
    return this.#enqueue(async () => {
      if (
        this.#owner !== from ||
        !(
          (from === 'agent' && to === 'mobile') ||
          (from === 'mobile' && to === 'agent') ||
          (from === 'mac' && to === 'agent')
        )
      )
        throw Error('CONTROL_CHANGED')
      const epoch = this.#epoch
      const snapshot = await refresh()
      if (epoch !== this.#epoch) throw Error('CONTROL_CHANGED')
      this.#owner = to
      this.#epoch++
      return snapshot
    })
  }

  // Stop immediately, including delivery of an already pending frame.
  stop(ended = false) {
    if (this.#owner === 'closed') return
    this.#owner = ended ? 'closed' : 'mac'
    this.#epoch++
  }
}
