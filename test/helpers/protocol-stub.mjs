// Minimal decorator/base-class stand-ins so the host coordinator can be tested
// with plain Node. DSH itself still supplies the real Typert implementation.
export function Remote() {
  return function decorator() {}
}

export class TypertRemoteService {
  constructor(ctx, name) {
    this.ctx = ctx
    this.name = name
  }
}
