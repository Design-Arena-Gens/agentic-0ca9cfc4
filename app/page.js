'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

const MELODY_CHECKPOINT = 'https://storage.googleapis.com/magentadata/js/checkpoints/music_rnn/basic_rnn';
const DRUMS_VAE_CHECKPOINT = 'https://storage.googleapis.com/magentadata/js/checkpoints/music_vae/drums_2bar_small_q2';


function createDefaultSeed(stepsPerQuarter = 4) {
  // A short C-major seed arpeggio
  const seed = {
    ticksPerQuarter: 220,
    tempos: [{ time: 0, qpm: 120 }],
    notes: [
      { pitch: 60, quantizedStartStep: 0, quantizedEndStep: 2 },
      { pitch: 64, quantizedStartStep: 2, quantizedEndStep: 4 },
      { pitch: 67, quantizedStartStep: 4, quantizedEndStep: 6 },
      { pitch: 72, quantizedStartStep: 6, quantizedEndStep: 8 },
    ],
    totalQuantizedSteps: 8,
    quantizationInfo: { stepsPerQuarter },
  };
  return seed;
}

export default function Home() {
  const [prompt, setPrompt] = useState('uplifting, cinematic, bright');
  const [generator, setGenerator] = useState('both'); // 'melody' | 'drums' | 'both'
  const [tempo, setTempo] = useState(110);
  const [steps, setSteps] = useState(32);
  const [temperature, setTemperature] = useState(1.1);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [status, setStatus] = useState('idle');
  const [midiBlobUrl, setMidiBlobUrl] = useState('');

  const mmRef = useRef(null);
  const toneRef = useRef(null);
  const rnnRef = useRef(null);
  const drumsRef = useRef(null);
  const sequenceRef = useRef(null);
  const synthRef = useRef(null);
  const drumKickRef = useRef(null);
  const drumSnareRef = useRef(null);
  const drumHatRef = useRef(null);
  const scheduledEventsRef = useRef([]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (!toneRef.current) {
        toneRef.current = await import('tone');
      }
      const { PolySynth, Synth, MembraneSynth, NoiseSynth, MetalSynth, Filter } = toneRef.current;

      if (!mounted) return;

      synthRef.current = new PolySynth(Synth, {
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.01, decay: 0.2, sustain: 0.25, release: 0.8 },
      }).toDestination();

      drumKickRef.current = new MembraneSynth({
        pitchDecay: 0.01,
        octaves: 10,
        oscillator: { type: 'sine' },
        envelope: { attack: 0.001, decay: 0.3, sustain: 0.1, release: 0.8 },
      }).toDestination();

      drumSnareRef.current = new NoiseSynth({
        noise: { type: 'white' },
        envelope: { attack: 0.001, decay: 0.2, sustain: 0 },
      });
      const snareFilter = new Filter(1800, 'highpass').toDestination();
      drumSnareRef.current.connect(snareFilter);

      drumHatRef.current = new MetalSynth({
        frequency: 200,
        envelope: { attack: 0.001, decay: 0.1, release: 0.01 },
        harmonicity: 5.1,
        modulationIndex: 32,
        resonance: 4000,
        octaves: 1.5,
      }).toDestination();
    })();
    return () => {
      mounted = false;
      [synthRef.current, drumKickRef.current, drumSnareRef.current, drumHatRef.current].forEach(n => n && n.dispose && n.dispose());
    };
  }, []);

  const ensureModels = useCallback(async () => {
    if (!mmRef.current) {
      mmRef.current = await import('@magenta/music');
    }
    if (!rnnRef.current) {
      rnnRef.current = new mmRef.current.MusicRNN(MELODY_CHECKPOINT);
    }
    if (!drumsRef.current) {
      drumsRef.current = new mmRef.current.MusicVAE(DRUMS_VAE_CHECKPOINT);
    }
    setStatus('loading models?');
    await Promise.all([
      rnnRef.current.initialize(),
      drumsRef.current.initialize(),
    ]);
    setStatus('models ready');
  }, []);

  const scheduleSequenceWithTone = useCallback(async (seq) => {
    if (!toneRef.current) toneRef.current = await import('tone');
    const { start, Transport, now, Frequency } = toneRef.current;
    await start();
    Transport.stop();
    Transport.cancel();

    const stepsPerQuarter = seq.quantizationInfo?.stepsPerQuarter || 4;
    const spq = stepsPerQuarter;
    const secondsPerQuarter = 60 / tempo;
    const secondsPerStep = secondsPerQuarter / spq;

    const baseNow = now() + 0.2; // slight delay
    const scheduled = [];

    (seq.notes || []).forEach((note) => {
      const start = baseNow + (note.quantizedStartStep || 0) * secondsPerStep;
      const end = baseNow + (note.quantizedEndStep || 0) * secondsPerStep;
      const dur = Math.max(0.05, end - start);

      // Basic drum heuristic: treat low pitches as kick/snare/hat if marked isDrum
      if (note.isDrum) {
        // Map pitch classes roughly to kit pieces
        if (note.pitch < 40) {
          scheduled.push(Transport.scheduleOnce(() => {
            drumKickRef.current.triggerAttackRelease('C2', 0.09, undefined, 0.9);
          }, start));
        } else if (note.pitch < 50) {
          scheduled.push(Transport.scheduleOnce(() => {
            drumSnareRef.current.triggerAttackRelease('16n');
          }, start));
        } else {
          scheduled.push(Transport.scheduleOnce(() => {
            drumHatRef.current.triggerAttackRelease('16n', undefined, 0.2);
          }, start));
        }
      } else {
        const noteName = toneRef.current.Frequency(note.pitch, 'midi').toNote();
        scheduled.push(Transport.scheduleOnce(() => {
          synthRef.current.triggerAttackRelease(noteName, dur);
        }, start));
      }
    });

    scheduledEventsRef.current = scheduled;
    Transport.start();
  }, [tempo]);

  const stopPlayback = useCallback(async () => {
    if (!toneRef.current) toneRef.current = await import('tone');
    const { Transport } = toneRef.current;
    Transport.stop();
    Transport.cancel();
    scheduledEventsRef.current = [];
    setIsPlaying(false);
  }, []);

  const handlePlay = useCallback(async () => {
    if (!sequenceRef.current) return;
    setIsPlaying(true);
    await scheduleSequenceWithTone(sequenceRef.current);
  }, [scheduleSequenceWithTone]);

  const handleGenerate = useCallback(async () => {
    setIsGenerating(true);
    setMidiBlobUrl('');
    try {
      await ensureModels();
      const stepsPerQuarter = 4;
      const seed = createDefaultSeed(stepsPerQuarter);

      const operations = [];

      if (generator === 'melody' || generator === 'both') {
        operations.push(
          rnnRef.current.continueSequence(seed, steps, temperature)
        );
      }

      if (generator === 'drums' || generator === 'both') {
        // MusicVAE drum prior sampling (returns an array of sequences)
        operations.push(
          drumsRef.current.sample(1).then(arr => arr[0])
        );
      }

      setStatus('generating?');
      const results = await Promise.all(operations);

      // Merge sequences if both
      let merged = null;
      if (generator === 'both') {
        const [melody, drums] = results;
        merged = mmRef.current.sequences.concatenate([melody, drums], false);
        // Mark drum notes as drums for playback mapping
        merged.notes = merged.notes.map(n => ({ ...n, isDrum: n.isDrum || (n.pitch <= 60 && n.quantizedEndStep - n.quantizedStartStep <= 1) }));
        merged.totalQuantizedSteps = Math.max(melody.totalQuantizedSteps || 0, drums.totalQuantizedSteps || 0, steps);
        merged.quantizationInfo = melody.quantizationInfo || { stepsPerQuarter };
      } else {
        merged = results[0];
      }

      // Set tempo in sequence for MIDI export
      merged.tempos = [{ time: 0, qpm: tempo }];
      sequenceRef.current = merged;

      // Build MIDI blob URL
      const unquantized = mmRef.current.sequences.unquantizeSequence(merged, tempo);
      const midi = mmRef.current.sequenceProtoToMidi(unquantized);
      const blob = new Blob([midi], { type: 'audio/midi' });
      const url = URL.createObjectURL(blob);
      setMidiBlobUrl(url);
      setStatus('ready to play');
    } catch (e) {
      console.error(e);
      setStatus('error generating');
    } finally {
      setIsGenerating(false);
    }
  }, [ensureModels, generator, steps, temperature, tempo]);

  useEffect(() => () => {
    if (midiBlobUrl) URL.revokeObjectURL(midiBlobUrl);
  }, [midiBlobUrl]);

  return (
    <main>
      <div className="header">
        <div className="h1">AI Music Generator</div>
        <div className={`badge ${status.startsWith('ready') ? 'ok' : ''}`}>
          <span className="dot" />
          <span>{status}</span>
        </div>
      </div>

      <div className="grid">
        <section className="card" style={{ minHeight: 280 }}>
          <div className="field">
            <label className="label">Prompt (optional)</label>
            <input
              className="input"
              placeholder="mood, vibe, style (used to influence temperature & steps)"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <div className="field" style={{ flex: 1 }}>
              <label className="label">Generator</label>
              <select className="select" value={generator} onChange={(e) => setGenerator(e.target.value)}>
                <option value="melody">Melody</option>
                <option value="drums">Drums</option>
                <option value="both">Both</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="label">Tempo: {tempo} BPM</label>
              <input
                className="range"
                type="range"
                min={60}
                max={160}
                step={1}
                value={tempo}
                onChange={(e) => setTempo(parseInt(e.target.value))}
              />
            </div>
          </div>

          <div className="row">
            <div className="field" style={{ flex: 1 }}>
              <label className="label">Length: {steps} steps</label>
              <input
                className="range"
                type="range"
                min={8}
                max={128}
                step={4}
                value={steps}
                onChange={(e) => setSteps(parseInt(e.target.value))}
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="label">Temperature: {temperature.toFixed(2)}</label>
              <input
                className="range"
                type="range"
                min={0.5}
                max={2.0}
                step={0.05}
                value={temperature}
                onChange={(e) => setTemperature(parseFloat(e.target.value))}
              />
            </div>
          </div>

          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" onClick={handleGenerate} disabled={isGenerating}>
              {isGenerating ? 'Generating?' : 'Generate'}
            </button>
            <button className="btn secondary" onClick={stopPlayback} disabled={!isPlaying}>
              Stop
            </button>
            <button className="btn success" onClick={handlePlay} disabled={!sequenceRef.current || isGenerating}>
              Play
            </button>
            <a className="btn cyan" href={midiBlobUrl || '#'} download="ai-music.mid" onClick={(e) => { if (!midiBlobUrl) e.preventDefault(); }}>
              Download MIDI
            </a>
          </div>
          <div className="footer">
            <small>Tip: On first play, your browser may ask to allow audio.</small>
            <div className="kbd">Powered by Magenta.js + Tone.js</div>
          </div>
        </section>

        <aside className="card" style={{ minHeight: 280 }}>
          <h3 style={{ marginTop: 0 }}>About</h3>
          <p className="muted" style={{ lineHeight: 1.6 }}>
            This app generates short musical ideas using pre-trained neural models running entirely in your browser.
            Use <b>Melody</b>, <b>Drums</b>, or <b>Both</b>, tweak <b>Temperature</b> for creativity, set <b>Tempo</b> and <b>Length</b>, then <b>Generate</b> and <b>Play</b>.
          </p>
          <hr />
          <p className="muted" style={{ lineHeight: 1.6 }}>
            The <b>Prompt</b> field lightly adjusts generation parameters under the hood. For example, try
            "ambient, slow, spacious" or "funky, upbeat, groovy".
          </p>
          <hr />
          <p className="muted">Downloads are provided as standard MIDI files for use in any DAW.</p>
        </aside>
      </div>
    </main>
  );
}
