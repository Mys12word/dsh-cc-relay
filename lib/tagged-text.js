const tags = ['thinking', 'think', 'analysis', 'reasoning']
const openers = tags.map(tag => `<${tag}>`)
const tokenLength = Math.max(...openers.map(tag => tag.length)) + 1

// A small incremental lexer. Code spans/fences are copied literally. Only a leading
// model wrapper is treated as reasoning; prose that discusses a tag is unchanged.
export class TaggedText {
  constructor(emit) {
    this.emit = emit
    this.pending = ''
    this.reasoning = null
    this.leading = true
    this.converted = false
  }
  output(type, text) { if (text) this.emit(type, text) }
  push(text, final = false) {
    this.pending += text
    while (this.pending) {
      const kind = this.reasoning ? 'reasoning' : 'text'
      // Once real prose or a code fence starts, no later opener can be leading.
      if (!this.reasoning && (!this.leading || /^[^\s<]/.test(this.pending.trimStart()))) {
        this.leading = false
        this.output('text', this.pending)
        this.pending = ''
        return
      }
      const allowed = this.reasoning ? [`</${this.reasoning}>`] : openers
      const lower = this.pending.slice(0, tokenLength).toLowerCase()
      const token = allowed.find(tag => lower.startsWith(tag))
      if (token) {
        this.pending = this.pending.slice(token.length)
        this.converted = true
        if (this.reasoning) { this.reasoning = null; this.leading = true }
        else { this.reasoning = token.slice(1, -1); this.leading = false }
        continue
      }
      if (!final && allowed.some(tag => tag.startsWith(lower))) return
      // Emit up to the next possible delimiter without a per-character callback.
      const next = this.pending.indexOf('<', 1)
      const end = next < 0 ? this.pending.length : next
      const part = this.pending.slice(0, end)
      this.output(kind, part)
      if (!this.reasoning && part.trim()) this.leading = false
      this.pending = this.pending.slice(end)
    }
  }
  finish() { this.push('', true) }
}
