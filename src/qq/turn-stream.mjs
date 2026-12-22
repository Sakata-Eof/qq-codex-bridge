const MAX_CHARS = 5500;

function prefix(text, end) {
  const length = Math.min(text.length, end);
  return text.slice(0, /[\uD800-\uDBFF]/.test(text[length - 1] || '') ? length - 1 : length);
}

function preview(text) {
  // Let the normal result formatter decide how to display local attachment links.
  const pendingLink = /!?\[[^\]\r\n]*(?:$|\]$|\]\(<?(?:[a-z]:?|\.{1,2}|fi?l?e?:?\/?|\\)?$)/i.exec(text);
  const localLink = /!?\[[^\]\r\n]*\]\(<?(?:[a-z]:[\\/]|\/|\\\\|file:\/\/|\.{1,2}[\\/])/i.exec(text);
  const end = Math.min(pendingLink?.index ?? text.length, localLink?.index ?? text.length, text.endsWith('!') ? text.length - 1 : text.length);
  return text.slice(0, end).trimEnd();
}

export class QQTurnStream {
  constructor(transport) {
    this.transport = transport;
    this.text = '';
    this.sent = '';
    this.items = new Map();
    this.limit = MAX_CHARS;
  }

  message(id, text, complete = false) {
    if (this.finishing || typeof id !== 'string' || typeof text !== 'string') return;
    if (this.item?.id !== id) {
      if (this.items.has(id)) return;
      if (this.item) this.item.end = this.text.length;
      this.item = { id, start: this.text.length, separator: this.text ? '\n\n' : '' };
      this.items.set(id,this.item);
    }
    const { start, separator } = this.item;
    const previous = this.text.slice(start + separator.length);
    const next = this.text.slice(0, start) + separator + (complete ? text : previous + text);
    // Codex can revise a message on completion. QQ cannot replace an already visible prefix.
    if (!next.startsWith(this.attempted || this.sent)) {
      this.item.revised = true;
      return;
    }
    this.text = next.slice(0, MAX_CHARS);
    this.flush();
  }

  pause(paused) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (!paused) this.flush();
  }

  flush() {
    if (this.paused || this.finishing || this.failure || this.flight) return;
    const snapshot = prefix(preview(this.text), this.limit);
    if (snapshot === this.sent || !snapshot.startsWith(this.sent)) return;
    this.flight = this.write(snapshot, false).finally(() => {
      this.flight = undefined;
      this.flush();
    });
  }

  async write(text, done) {
    this.attempted = text;
    try {
      const result = await this.transport.write(text, done);
      this.sent = text;
      if (Number.isInteger(result.remaining) && result.remaining > 0) {
        this.hasRemainingLimit = true;
      }
      // A zero before QQ has reported a positive budget is ambiguous, even on the first fragment.
      if (this.hasRemainingLimit && Number.isInteger(result.remaining) && result.remaining >= 0) {
        this.limit = Math.min(this.limit, text.length + result.remaining);
      }
      return result;
    } catch (error) {
      this.failure = error;
      return null;
    }
  }

  async finish(finalId, finalText, displayText) {
    this.finishing = true;
    this.pause(true);
    await this.flight;
    const item = this.items.get(finalId);
    const resultStart = item ? item.start + item.separator.length : 0;
    const matchesResult = displayText && item && item===this.item && !item.revised && this.text.slice(resultStart) === finalText;
    const completeText = matchesResult ? this.text.slice(0, resultStart) + displayText : '';
    const complete = completeText && completeText.length <= this.limit && completeText.startsWith(this.sent);

    let sealed;
    if (this.sent && (!this.failure || this.failure.definite === true)) {
      const target=!this.failure&&complete?completeText:this.sent;
      sealed=await this.write(target,true);
      if (sealed && target===completeText) {
        return { status:'sent', acceptedParts:1, uncertain:false, auditFailed:sealed.auditFailed };
      }
      if (!sealed && this.failure.definite===true && target!==this.sent) sealed=await this.write(this.sent,true);
    }

    if (!item || !displayText) return null;
    const confirmed=this.sent.slice(resultStart,item.end);
    const attempted=this.attempted?.slice(resultStart,item.end);
    if (!sealed && this.failure && this.failure.definite!==true && attempted) {
      return { status:'unknown', acceptedParts:confirmed?1:0, uncertain:true, error:true };
    }
    if (!confirmed) return null;
    if (!displayText.startsWith(confirmed)) {
      return { status:'partial', acceptedParts:1, uncertain:false, error:true, auditFailed:sealed?.auditFailed };
    }
    const remainder=displayText.slice(confirmed.length);
    if (!sealed && !remainder.trim()) {
      return { status:'unknown', acceptedParts:1, uncertain:true, error:true };
    }
    return { status:'sent', acceptedParts:1, uncertain:false, remainder:remainder.trim()?remainder:'', auditFailed:sealed?.auditFailed };
  }
}
