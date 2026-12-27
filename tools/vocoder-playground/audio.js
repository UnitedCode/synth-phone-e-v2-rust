// This Web Audio adapter owns the transport. Rust renders the synth and all effects.
class Vocoder {
  constructor(module,port) {
    this.port=port;
    this.dsp = new WebAssembly.Instance(module).exports;
    this.io = new Float32Array(this.dsp.memory.buffer,this.dsp.block(),584);
    this.pos = 0;
    this.play = false;
    this.offset = 256;
    this.counter = 0;
    this.record = false;
    this.port.onmessage = ({data:d}) => {
      if (d.take) {
        this.mic = d.take;
        this.events = d.events;
        this.end = d.end;
      }
      if (d.controls) this.io.set(d.controls,272);
      if (d.loop !== undefined) this.loop = d.loop;
      if (d.volume !== undefined) this.volume = d.volume;
      if (d.position !== undefined) this.seek(d.position);
      if (d.record !== undefined) {
        this.record = d.record;
        if (!this.record) this.port.postMessage({finished:true});
      }
      if (d.play !== undefined) {
        this.play = d.play;
        if (!d.play) this.port.postMessage({position:this.pos});
      }
    };
  }
  seek(pos) {
    this.pos = pos;
    this.index = 0;
    while (this.index+1<this.events.length && this.events[this.index+1][0]<=pos) this.index++;
    this.offset=256;
    this.dsp.reset();
  }
  render() {
    if (this.loop && (this.pos>=this.loop[1] || this.pos<this.loop[0])) this.seek(this.loop[0]);
    if (this.pos>=this.end) {
      this.play=false;
      this.port.postMessage({ended:true});
      return;
    }
    while(this.index+1<this.events.length && this.events[this.index+1][0]<=this.pos) this.index++;
    const event=this.events[this.index];
    const remain=(this.loop ? this.loop[1] : this.end)-this.pos;
    this.limit=Math.min(256,remain);
    for(let i=0;i<256;i++) this.io[i]=this.mic[this.pos+i]||0;
    for(let i=0;i<16;i++) this.io[256+i]=event[i+1];
    this.dsp.tick();
    this.offset=0;
    // Short fade before a loop wrap or the end of the file.
    if(remain<512) for(let i=0;i<this.limit;i++) this.io[288+i]*=Math.min(1,(remain-i)/256);
    if(this.counter++%6===0) this.port.postMessage({
      position:this.pos,levels:this.io.slice(544),notes:event
    });
  }
  process(_,outputs) {
    if(!this.play || !this.mic) return true;
    const out=outputs[0][0];
    let n=0;
    while(n<out.length) {
      if(this.offset>=(this.limit||256)) this.render();
      if(!this.play)break;
      const count=Math.min(this.limit-this.offset,out.length-n);
      for(let i=0;i<count;i++) {
        this.gain=(this.gain??this.volume)*0.995+this.volume*0.005;
        out[n++]=this.io[288+this.offset++]*this.gain;
      }
      this.pos+=count;
    }
    if(this.record && n) this.port.postMessage({pcm:out.slice(0,n)});
    return true;
  }
}
