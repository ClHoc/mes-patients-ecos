// Capte le micro pour la conversation en direct : envoie à la page des blocs de 50 ms
// (800 échantillons 16 bits à 16 kHz), le format attendu par Gemini Live.
class Capteur extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bloc = new Int16Array(800);
    this.n = 0;
  }
  process(entrees) {
    const canal = entrees[0] && entrees[0][0];
    if (canal) {
      for (let i = 0; i < canal.length; i++) {
        const x = Math.max(-1, Math.min(1, canal[i]));
        this.bloc[this.n++] = x < 0 ? x * 32768 : x * 32767;
        if (this.n === this.bloc.length) {
          this.port.postMessage(this.bloc.buffer.slice(0));
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("capteur", Capteur);
