// Voice huddles: a WebRTC mesh. Each participant holds one peer connection per other participant.
// The newest arrival sends offers to everyone already in the call, which avoids offer collisions.
// Video can be added later by adding a video track to localStream and renegotiating.
import { create } from 'zustand';
import type { Huddle, IceServer, ID, RTCSignal } from '@hearth/shared';
import { get as getStore, errorToast } from './store';

interface HuddleState {
  channelId: ID | null;
  muted: boolean;
  deafened: boolean;
  connecting: boolean;
  peerStates: Record<ID, RTCPeerConnectionState>;
  localLevel: number;
}

export const useHuddle = create<HuddleState>(() => ({ channelId: null, muted: false, deafened: false, connecting: false, peerStates: {}, localLevel: 0 }));
const setH = useHuddle.setState;

class HuddleManager {
  peers = new Map<ID, RTCPeerConnection>();
  audios = new Map<ID, HTMLAudioElement>();
  pendingIce = new Map<ID, RTCIceCandidateInit[]>();
  local: MediaStream | null = null;
  ice: IceServer[] = [];
  meter: { ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null = null;
  speaking = false;

  private sock() { return (window as any).__hearthSocket as import('socket.io-client').Socket | undefined; }

  async join(channelId: ID) {
    const cur = useHuddle.getState().channelId;
    if (cur === channelId) return;
    if (cur) this.leave();
    setH({ connecting: true, channelId });
    try {
      this.local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch {
      setH({ connecting: false, channelId: null });
      errorToast(new Error('Microphone access was blocked. Allow it in your browser or system settings to join.'));
      return;
    }
    if (useHuddle.getState().muted) this.local.getAudioTracks().forEach((t) => (t.enabled = false));
    this.startMeter();
    const s = this.sock();
    s?.emit('huddle:join', { channelId }, (r: { ok: boolean; error?: string; iceServers?: IceServer[]; huddle?: Huddle }) => {
      if (!r.ok) { this.cleanup(); errorToast(new Error(r.error ?? 'Could not join the call')); return; }
      this.ice = r.iceServers ?? [];
      setH({ connecting: false });
      const me = getStore().me!.id;
      for (const p of r.huddle!.participants) if (p.userId !== me) this.call(p.userId, channelId);
    });
  }

  leave() {
    const channelId = useHuddle.getState().channelId;
    if (channelId) this.sock()?.emit('huddle:leave', { channelId });
    this.cleanup();
  }

  private cleanup() {
    for (const pc of this.peers.values()) pc.close();
    for (const a of this.audios.values()) { a.srcObject = null; a.remove(); }
    this.peers.clear(); this.audios.clear(); this.pendingIce.clear();
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = null;
    if (this.meter) { clearInterval(this.meter.timer); this.meter.ctx.close().catch(() => {}); this.meter = null; }
    setH({ channelId: null, connecting: false, peerStates: {}, localLevel: 0 });
  }

  toggleMute() {
    const muted = !useHuddle.getState().muted;
    setH({ muted });
    this.local?.getAudioTracks().forEach((t) => (t.enabled = !muted));
    this.sendMedia();
  }

  toggleDeafen() {
    const deafened = !useHuddle.getState().deafened;
    setH({ deafened });
    for (const a of this.audios.values()) a.muted = deafened;
  }

  private sendMedia() {
    const { channelId, muted } = useHuddle.getState();
    if (channelId) this.sock()?.emit('huddle:media', { channelId, muted, speaking: this.speaking && !muted, video: false });
  }

  private startMeter() {
    if (!this.local) return;
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(this.local);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    let quietFor = 0;
    const timer = setInterval(() => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / buf.length);
      setH({ localLevel: rms });
      const loud = rms > 0.035 && !useHuddle.getState().muted;
      quietFor = loud ? 0 : quietFor + 1;
      const speaking = loud || (this.speaking && quietFor < 4);
      if (speaking !== this.speaking) { this.speaking = speaking; this.sendMedia(); }
    }, 120);
    this.meter = { ctx, timer };
  }

  private pc(peer: ID, channelId: ID) {
    let pc = this.peers.get(peer);
    if (pc) return pc;
    pc = new RTCPeerConnection({ iceServers: this.ice as RTCIceServer[] });
    this.peers.set(peer, pc);
    this.local?.getTracks().forEach((t) => pc!.addTrack(t, this.local!));
    pc.onicecandidate = (e) => { if (e.candidate) this.sock()?.emit('huddle:signal', { to: peer, channelId, data: { type: 'candidate', candidate: e.candidate.toJSON() } }); };
    pc.ontrack = (e) => {
      let a = this.audios.get(peer);
      if (!a) { a = document.createElement('audio'); a.autoplay = true; a.style.display = 'none'; document.body.appendChild(a); this.audios.set(peer, a); }
      a.srcObject = e.streams[0];
      a.muted = useHuddle.getState().deafened;
      a.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      setH((s) => ({ peerStates: { ...s.peerStates, [peer]: pc!.connectionState } }));
      if (pc!.connectionState === 'failed') pc!.restartIce();
    };
    return pc;
  }

  private async call(peer: ID, channelId: ID) {
    const pc = this.pc(peer, channelId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.sock()?.emit('huddle:signal', { to: peer, channelId, data: { type: 'offer', sdp: offer.sdp! } });
  }

  async onSignal(from: ID, channelId: ID, data: RTCSignal) {
    if (useHuddle.getState().channelId !== channelId) return;
    const pc = this.pc(from, channelId);
    try {
      if (data.type === 'offer') {
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sock()?.emit('huddle:signal', { to: from, channelId, data: { type: 'answer', sdp: answer.sdp! } });
        this.flushIce(from, pc);
      } else if (data.type === 'answer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        this.flushIce(from, pc);
      } else if (data.type === 'candidate') {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate as RTCIceCandidateInit);
        else this.pendingIce.set(from, [...(this.pendingIce.get(from) ?? []), data.candidate as RTCIceCandidateInit]);
      }
    } catch (e) { console.warn('huddle signal failed', e); }
  }

  private flushIce(peer: ID, pc: RTCPeerConnection) {
    for (const c of this.pendingIce.get(peer) ?? []) pc.addIceCandidate(c).catch(() => {});
    this.pendingIce.delete(peer);
  }

  onPeerLeft(userId: ID, channelId: ID) {
    if (useHuddle.getState().channelId !== channelId) return;
    this.peers.get(userId)?.close();
    this.peers.delete(userId);
    const a = this.audios.get(userId);
    if (a) { a.srcObject = null; a.remove(); this.audios.delete(userId); }
    setH((s) => { const p = { ...s.peerStates }; delete p[userId]; return { peerStates: p }; });
  }

  onState(h: Huddle) {
    const { channelId } = useHuddle.getState();
    if (channelId !== h.channelId) return;
    const me = getStore().me?.id;
    // If the server no longer lists us (e.g. we reconnected), clean up.
    if (!h.participants.some((p) => p.userId === me) && !useHuddle.getState().connecting) this.cleanup();
  }
}

export const huddle = new HuddleManager();
window.addEventListener('beforeunload', () => huddle.leave());
