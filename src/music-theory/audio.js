// Short synthetic pitches for harmony education; all examples use the same instrument.
export function frequency(midi) { return 440 * 2 ** ((midi - 69) / 12); }
export function createAudio({getMuted=()=>false,onError=()=>{}}={}) {
  let context, generation=0, running=[], timer=0, lastEffect=-Infinity;
  const stop = () => {
    generation++;
    clearTimeout(timer);
    for (const {osc,gain} of running) {
      try { gain.gain.cancelScheduledValues(context.currentTime); gain.gain.setTargetAtTime(0.0001,context.currentTime,.015); osc.stop(context.currentTime+.06); } catch {}
    }
    running=[];
  };
  async function unlock() {
    try {
      const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioContext) throw Error('audio unavailable');
      context ||= new AudioContext();
      if (context.state !== 'running') await context.resume();
      return context.state === 'running';
    } catch { onError('이 기기에서는 소리를 재생할 수 없어요. 음이름으로 학습할 수 있습니다.'); return false; }
  }
  async function play(frames, {onFrame=()=>{},onEnd=()=>{}}={}) {
    stop();
    const serial=generation;
    if(getMuted() || !Array.isArray(frames) || !frames.length) return false;
    if(!await unlock() || serial!==generation || getMuted()) return false;
    const normalized=frames.map(f=>({notes:[...new Set(f.notes||[])].filter(n=>Number.isInteger(n)&&n>=0&&n<=127),label:f.label||''})).filter(f=>f.notes.length);
    if(!normalized.length)return false;
    const span=1.14, duration=.92, start=context.currentTime+.025;
    for (const [i,frame] of normalized.entries()) {
      const t=start+i*span;
      const level=.15/Math.sqrt(frame.notes.length);
      for (const n of frame.notes) {
        const osc=context.createOscillator(), gain=context.createGain();
        osc.type='triangle';osc.frequency.value=frequency(n);
        gain.gain.setValueAtTime(.0001,t);
        gain.gain.linearRampToValueAtTime(level,t+.018);
        gain.gain.exponentialRampToValueAtTime(level*.6,t+.24);
        gain.gain.exponentialRampToValueAtTime(.0001,t+duration);
        osc.connect(gain);gain.connect(context.destination);osc.start(t);osc.stop(t+duration+.02);
        const voice={osc,gain};running.push(voice);
        osc.onended=()=>{running=running.filter(v=>v!==voice);osc.disconnect();gain.disconnect();};
      }
    }
    let index=0;
    function announceFrame() {
      if(serial!==generation)return;
      if(index>=normalized.length){onEnd();return;}
      onFrame(normalized[index],index++);
      timer=setTimeout(announceFrame,span*1000);
    }
    announceFrame();
    return true;
  }
  // Quiet, non-musical mechanism Foley using the existing AudioContext.
  // No music playback or sample download is added; chord comparisons retain
  // the same pitch/level/timing. Keep effects out of active listening frames.
  function effect(type) {
    if(getMuted()||running.length||typeof context==='undefined'||context.state!=='running')return false;
    const specs={
      dropping:[.16,430,.035],closing:[.06,1800,.05],lifting:[.19,510,.031],
      returning:[.13,640,.024],releasing:[.12,1150,.033],slip:[.14,840,.045],
      prize:[.19,1250,.055],miss:[.09,280,.032],correct:[.15,2100,.038],incorrect:[.08,530,.024],
    };
    const spec=specs[type];if(!spec)return false;
    const now=context.currentTime;
    if(now-lastEffect<.065)return false;
    lastEffect=now;
    try{
      const [duration,band,amplitude]=spec,length=Math.max(1,Math.floor(context.sampleRate*duration));
      const buffer=context.createBuffer(1,length,context.sampleRate),samples=buffer.getChannelData(0);
      let smooth=0;
      for(let i=0;i<length;i++){const x=(Math.random()*2-1);smooth=.68*smooth+.32*x;samples[i]=.7*x+.3*smooth;}
      const source=context.createBufferSource(),filter=context.createBiquadFilter(),gain=context.createGain();
      source.buffer=buffer;filter.type='bandpass';filter.frequency.setValueAtTime(band,now);filter.Q.value=1.2;
      gain.gain.setValueAtTime(.0001,now);gain.gain.linearRampToValueAtTime(amplitude,now+.008);gain.gain.exponentialRampToValueAtTime(.0001,now+duration);
      source.connect(filter);filter.connect(gain);gain.connect(context.destination);
      source.onended=()=>{source.disconnect();filter.disconnect();gain.disconnect();};source.start(now);return true;
    }catch{return false;}
  }
  return {unlock,play,stop,effect};
}
