// Browser UI and Web Audio host. All signal processing lives in src/lib.rs.
const $=id=>document.getElementById(id), rate=44100;
const meta=[
 ['Bands',8,40,1,'','More bands separate vowel detail. Fewer give a coarser robotic sound.'],
 ['Attack',0.5,35,0.01,' ms','How quickly syllables open the filters.'],
 ['Release',2,240,0.01,' ms','Lengthen to carry vowels across syllables.'],
 ['Bandwidth',45,200,1,'%','Narrow the filters for resonance or widen them for a rounder sound.'],
 ['Formant',-12,12,0.1,' st','Move vowel resonances without changing the MIDI notes.'],
 ['Band shift',-6,6,0.1,' bands','Slide speech energy up or down across neighboring bands.'],
 ['Wave blend',0,100,1,'','Move from triangle through saw to square.'],
 ['Transpose',-24,24,1,' st','Shift all carrier notes in semitones.'],
 ['Detune',0,40,0.5,' ct','Blend in a second oscillator a few cents sharp.'],
 ['Whisper',0,100,1,'%','Replace some or all of the pitched carrier with noise.'],
 ['Drive',0,100,1,'%','Add soft saturation to the wet signal.'],
 ['Consonants',0,10,0.1,'','Vocode S on the phone. Turn up to emphasize S and T sounds.'],
 ['Noise onset',800,7500,50,' Hz','Where the consonant noise starts entering the upper bands.'],
 ['Wet mix',0,100,1,'%','At 100% the original microphone is completely absent.'],
 ['Brightness',-12,12,0.5,' dB','Tilt the high frequencies up or down relative to the bass.']
];
const defaults=[28,2.22,9.71,100,0,0,50,0,0,0,0,5,2300,100,0];
const factory={
 'Current · 28 bands':defaults,
 'Discovery':[20,3,25,92,0,0,50,0,9,0,20,5,2400,100,1],
 'Vintage robot':[12,5,40,78,-1,0,100,0,0,0,15,3,2800,100,-2],
 'Modern clarity':[32,2,12,105,0,0,50,0,0,0,4,6,2200,100,2],
 'Robot choir':[24,15,90,120,1,0,46,0,16,4,8,4,2600,100,0],
 'Cyberpunk':[16,1,15,70,-2,1,100,0,6,0,68,6,1800,100,2],
 'Talking bass':[20,4,30,110,-2,0,50,-12,4,0,28,5,2300,100,-1],
 'Whisper':[28,2,20,100,0,0,50,0,0,100,0,2,3600,100,-4]
};
const storageKey='synthphone.vocoder-lab.1';
const valid=v=>Array.isArray(v)&&v.length===meta.length&&v.every((x,i)=>Number.isFinite(x)&&x>=meta[i][1]&&x<=meta[i][2]&&(i!==0||Number.isInteger(x)));
let users=new Map(), patch=[...defaults], current=Object.keys(factory)[0];
try{for(const [n,v] of JSON.parse(localStorage.getItem(storageKey)||'[]'))if(typeof n==='string'&&!Object.hasOwn(factory,n)&&valid(v)) users.set(n,v)}catch{}
function hint(text){$('hint').textContent=text}
function baseline(){return users.get(current)||factory[current]}
function refresh(){
 const select=$('preset');select.replaceChildren();
 for(const [label,keys] of [['Presets',Object.keys(factory)],['Saved',[...users.keys()]]]){
   if(!keys.length)continue;
   const group=document.createElement('optgroup');group.label=label;
   for(const key of keys)group.append(new Option(key,key));
   select.append(group);
 }
 select.value=current;$('delete').hidden=!users.has(current);
}
function save(name,values){
 if(!name||Object.hasOwn(factory,name)||!valid(values)){hint('Choose a name outside the factory presets.');return}
 users.set(name,[...values]);current=name;refresh();recall();persist();
}
function persist(){
 try{localStorage.setItem(storageKey,JSON.stringify([...users]));hint('Presets saved in this browser. Export a copy to keep it with you.')}
 catch{hint('Saved for this session. Use Export preset to keep a permanent copy.')}
}
function download(blob,name){
 const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=name;
 document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
$('save').onclick=()=>{$('name').value=users.has(current)?current:'';$('dialog').showModal();$('name').select()};
$('cancel').onclick=()=>$('dialog').close();
$('form').onsubmit=e=>{
 e.preventDefault();const name=$('name').value.trim();
 if(!name||Object.hasOwn(factory,name)){alert('Enter a new preset name.');return}
 if(users.has(name)&&!confirm('Replace “'+name+'”?'))return;
 $('dialog').close();save(name,patch)
};
$('delete').onclick=()=>{if(confirm('Delete “'+current+'”?')){users.delete(current);current=Object.keys(factory)[0];refresh();recall();persist()}};
$('export').onclick=()=>download(new Blob([JSON.stringify({name:current,settings:Object.fromEntries(meta.map(([n],i)=>[n,patch[i]]))},null,2)],{type:'application/json'}),'Vocoder-'+current+'.json');
$('import').onclick=()=>$('upload').click();
$('upload').onchange=async e=>{
 try{const f=e.target.files[0];if(!f)return;if(f.size>16000)throw Error();
 const obj=JSON.parse(await f.text()),values=meta.map(([n])=>obj.settings[n]);if(!valid(values))throw Error();
 let name=String(obj.name||'Imported').slice(0,40),i=1;const stem=name;
 while(Object.hasOwn(factory,name)||users.has(name))name=stem+' '+i++;
 save(name,values)
 }catch{hint('Choose a valid JSON preset exported from Vocoder Lab.')}finally{e.target.value=''}
};

let node,context,wasm,token=0,take=0,position=0,duration=60,loop=null,playing=false,ready=false,solo=false,hold=false,recording=false;
const send=data=>node?.port.postMessage(data);
const pressed=(key,on)=>$(key).setAttribute('aria-pressed',String(on));
const sec=t=>Math.round(t*rate);
const time=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
function fill(el){el.style.setProperty('--fill',(100*(+el.value-el.min)/(el.max-el.min))+'%')}
function display(i){
 const v=patch[i],el=$('p'+i);
 el.value=v;fill(el);
 $('o'+i).textContent=i===6?(v===0?'Triangle':v===50?'Saw':v===100?'Square':v<50?'Tri / Saw '+(v*2)+'%':'Saw / Sqr '+(v*2-100)+'%'):(v>0&&[4,5,7,14].includes(i)?'+':'')+v+meta[i][4];
 el.setAttribute('aria-valuetext',$('o'+i).textContent)
}
function controls(){
 const c=[...patch,Number(hold)];if(solo)c[13]=0;send({controls:c});
 $('readout').textContent=patch[0]+' bands';
 $('reset').textContent=patch.some((v,i)=>v!==baseline()[i])?'Reset •':'Reset';
 if(!playing)meters([])
}
for(const [n,[title,indices]] of [['Carrier',[6,7,8,9,10]],['Filter bank',[0,3,4,5,14]],['Articulation',[1,2,11,12,13]]].entries()){
 const div=document.createElement('div');div.className='bank';
 div.innerHTML='<div class="title"><h2>'+title+'</h2><span class="tag">0'+(n+1)+'</span></div>';
 $('banks').append(div);
 for(const i of indices){
   const [label,min,max,step,,detail]=meta[i],row=document.createElement('div');row.className='setting';
   row.innerHTML='<label for="p'+i+'">'+label+'<output id="o'+i+'" for="p'+i+'"></output></label><input id="p'+i+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'">';
   row.title=detail;div.append(row);const input=$('p'+i);
   input.oninput=()=>{patch[i]=+input.value;display(i);controls();hint(detail)};
   input.ondblclick=()=>{input.value=baseline()[i];input.oninput()};
   input.onfocus=()=>hint(detail);
 }
}
function recall(){
 patch=[...baseline()];patch.forEach((_,i)=>display(i));hold=solo=false;
 pressed('hold',false);pressed('dry',false);controls();$('delete').hidden=!users.has(current)
}
$('preset').onchange=e=>{current=e.target.value;recall();hint('Double-click a slider to return to this preset’s value.')};
$('reset').onclick=recall;
$('hold').onclick=()=>{hold=!hold;pressed('hold',hold);controls();hint(hold?'Holding the vowel envelope. MIDI notes keep changing.':'Live vowel tracking resumed.')};
$('dry').onclick=()=>{solo=!solo;pressed('dry',solo);controls();hint(solo?'Listening to the dry vocal. Click Dry solo again to hear the vocoder.':'Vocoder mix restored.')};
$('volume').oninput=()=>{fill($('volume'));send({volume:+$('volume').value/100})};
const canvas=$('timeline'),g=canvas.getContext('2d'),h=$('bands').getContext('2d');
let envelope=[];
function meters(levels){
 h.clearRect(0,0,720,164);const w=720/patch[0];
 for(let i=0;i<patch[0];i++){
  const val=Math.min(1,Math.log1p((levels[i]||0)*1200)/5);
  for(let j=0;j<20;j++){
   h.fillStyle=j<=val*19?(j>15?'#f7bd75':'#78edc6'):'#283542';
   h.fillRect(i*w+2,157-8*j,w-4,5);
  }
 }
}
function timeline(){
 const scale=1460/duration,x=scale*position;
 $('clock').innerHTML=time(position)+' <span>/ '+time(duration)+'</span>';
 $('seek').value=position;
 g.clearRect(0,0,1460,160);
 if(loop){g.fillStyle='#283f46';g.fillRect(loop[0]*scale,0,(loop[1]-loop[0])*scale,160)}
 for(let i=0;i<365;i++){
   g.fillStyle=i*4<x?'#7ef0c8':'#8697ad';
   const height=envelope[i]||1;g.fillRect(i*4,80-height,2.9,height*2)
 }
 if(loop)for(const edge of loop){g.fillStyle='#efb16a';g.fillRect(edge*scale-2,0,4,160)}
 g.fillStyle='#fff';g.fillRect(x-1,0,3,160)
}
function changeLoop(active,start=position){
 const len=+$('loopLength').value,from=Math.min(start,duration-len);
 loop=active?[from,from+len]:null;pressed('loop',active);send({loop:loop?.map(sec)||null});timeline()
}
function jump(t){
 position=Math.max(0,Math.min(t,duration-0.002));
 if(loop)changeLoop(true,position);
 send({position:sec(position)});timeline()
}
$('loop').onclick=()=>changeLoop(!loop);
$('loopLength').onchange=()=>changeLoop(true,loop?.[0]??position);
$('restart').onclick=()=>jump(0);
$('seek').oninput=e=>jump(+e.target.value);
function playingUI(on){
 playing=on;
 $('play').innerHTML=on?'Ⅱ &nbsp; Pause':'▶ &nbsp; Play';
 if(!on)meters([])
}
async function toggle(){
 if(!ready)return;
 await context.resume();
 if(playing&&recording)stopRecording();
 playingUI(!playing);send({play:playing})
}
$('play').onclick=toggle;
document.addEventListener('keydown',e=>{
 if($('dialog').open||e.repeat||e.target.tagName==='SELECT')return;
 if(e.code==='Space'){e.preventDefault();toggle()}
});
let chunks=[],samples=0;
function stopRecording(){
 recording=false;send({record:false});$('record').disabled=true;
}
function finishRecording(){
 $('record').disabled=false;pressed('record',false);$('record').textContent='Record';
 if(!samples)return;
 const data=new DataView(new ArrayBuffer(44+2*samples));
 function tag(i,s){for(const c of s)data.setUint8(i++,c.charCodeAt(0))}
 function u32(i,v){data.setUint32(i,v,true)}
 tag(0,'RIFF');u32(4,36+2*samples);tag(8,'WAVEfmt ');u32(16,16);u32(20,65537);u32(24,rate);u32(28,rate*2);data.setUint16(32,2,true);data.setUint16(34,16,true);tag(36,'data');u32(40,2*samples);
 let j=44;for(const block of chunks)for(const x of block){data.setInt16(j,Math.round(x*32767),true);j+=2}
 download(new Blob([data.buffer],{type:'audio/wav'}),'Vocoder-take.wav');
 hint('Recording exported · '+(samples/rate).toFixed(1)+' seconds');chunks=[];samples=0
}
$('record').onclick=async()=>{
 if(!ready)return;
 if(recording)return stopRecording();
 await context.resume();recording=true;pressed('record',true);$('record').textContent='Stop 0:00';
 playingUI(true);send({record:true,play:true});hint('Recording the output as you play. Stop to save a WAV. Maximum 5 minutes.')
};
function message({data:d}){
 if(d.pcm){chunks.push(d.pcm);samples+=d.pcm.length;if(recording&&samples>=rate*300)stopRecording();return}
 if(d.finished){finishRecording();$('record').disabled=!ready;return}
 if(d.ended){playingUI(false);if(recording)stopRecording();jump(0);return}
 if(d.position!==undefined){position=d.position/rate;timeline()}
 if(d.levels){
  meters(d.levels);const notes=[];
  for(let i=1;i<17;i+=2)if(d.notes[i]>0){
   const key=Math.round(69+12*Math.log2(d.notes[i]/440)+patch[7]);
   notes.push(['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'][key%12]+(Math.floor(key/12)-1))
  }
  $('notes').textContent=notes.length?notes.join(' · '):'MIDI rest';
  if(recording)$('record').textContent='Stop '+time(samples/rate)
 }
}
function binary(id){
 const s=atob($(id).textContent),u=new Uint8Array(s.length);
 for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);
 return u.buffer
}
async function load(){
 const request=++token;
 ready=false;playingUI(false);send({play:false});changeLoop(false);
 if(recording)stopRecording();
 take=$('take').selectedIndex;
 $('source').textContent=take?'Pop Synth · original rests':'Pop Synth · legato';
 $('notes').textContent='MIDI · Track 2';
 $('play').disabled=$('record').disabled=true;$('play').textContent='Loading…';
 hint('Decoding local vocal…');
 const buffer=await context.decodeAudioData(binary('take'+take));
 if(request!==token)return;
 duration=take?218.91:60;position=take?19.2:0;
 const voice=buffer.getChannelData(0).slice(0,sec(duration));
 const stride=Math.floor(voice.length/365);
 envelope=Array.from({length:365},(_,i)=>{
   let peak=0;for(let j=i*stride;j<(i+1)*stride;j+=5)peak=Math.max(peak,Math.abs(voice[j]));
   return Math.min(77,2+130*Math.sqrt(peak))
 });
 $('seek').max=duration;timeline();
 node.port.postMessage({take:voice,events:schedules[take],position:sec(position),end:sec(duration)},[voice.buffer]);
 controls();$('volume').oninput();ready=true;
 $('play').disabled=$('record').disabled=false;playingUI(false);
 hint(take?'Original MIDI rests are preserved. Try 19 seconds.':'Press Play and drag a slider. Double-click it to restore the preset value.')
}
function error(e){console.error(e);$('play').textContent='Unavailable';hint('Open this local file in a current desktop browser with Web Audio and FLAC support. '+e.message)}
async function init(){
 refresh();recall();timeline();$('volume').oninput();
 context=new AudioContext({sampleRate:rate});
 wasm=await WebAssembly.compile(binary('wasm'));
 const worklet=Vocoder.toString()+`
 registerProcessor('vocoder',class extends AudioWorkletProcessor {
   constructor(options){super();this.engine=new Vocoder(options.processorOptions.module,this.port)}
   process(i,o){return this.engine.process(i,o)}
 })`;
 try {
   await context.audioWorklet.addModule('data:text/javascript;charset=UTF-8,'+encodeURIComponent(worklet));
   node=new AudioWorkletNode(context,'vocoder',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{module:wasm}});
   node.onprocessorerror=()=>error(Error('Audio engine stopped. Reload to restart.'));
 } catch(e) {
   // Some browsers disallow worklets on file URLs. Run the same Rust kernel
   // in larger buffers on the UI thread in that case.
   console.info('Using local Web Audio fallback',e.message);
   const ports=new MessageChannel();
   const engine=new Vocoder(wasm,ports.port1);
   node=context.createScriptProcessor(1024,0,1);
   node.port=ports.port2;
   node.onaudioprocess=e=>{const output=e.outputBuffer.getChannelData(0);output.fill(0);engine.process([],[[output]])};
 }
 node.port.onmessage=message;node.connect(context.destination);
 $('take').onchange=()=>load().catch(error);await load()
}
init().catch(error);
