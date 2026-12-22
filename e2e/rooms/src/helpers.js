// Runs in the browser page, next to livekit-client (window.LivekitClient). Plain JavaScript on purpose: the test
// serves this file as it is.
window.peer = {
  room: null,
  log: [],

  async join(url, token, opts) {
    const room = new LivekitClient.Room({ adaptiveStream: false, dynacast: false });
    this.room = room;
    room.on(LivekitClient.RoomEvent.Disconnected, (reason) => this.log.push({ ev: 'disconnected', reason }));
    room.on(LivekitClient.RoomEvent.ParticipantDisconnected, (p) =>
      this.log.push({ ev: 'participantDisconnected', identity: p.identity }),
    );
    // Like the real client: a subscribed audio track is played, which is also what makes the browser decode it
    // (without it totalAudioEnergy stays at 0).
    room.on(LivekitClient.RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === 'audio') document.body.appendChild(track.attach());
    });
    await room.connect(url, token);
    if (opts?.mic) await room.localParticipant.setMicrophoneEnabled(true);
  },

  async mic(on) {
    await this.room.localParticipant.setMicrophoneEnabled(on);
  },

  async share() {
    await this.room.localParticipant.setScreenShareEnabled(true, { audio: false });
  },

  async camera() {
    await this.room.localParticipant.setCameraEnabled(true);
  },

  state() {
    const r = this.room;
    return {
      connection: r ? r.state : 'none',
      remotes: r ? [...r.remoteParticipants.values()].map((p) => p.identity) : [],
      log: this.log,
    };
  },

  async leave() {
    if (this.room) await this.room.disconnect();
  },

  // Counters of what really arrived, from getStats of every subscribed track.
  async stats() {
    const out = { audio: [], video: [], pair: null };
    for (const p of this.room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) {
        const track = pub.track;
        if (!track || !track.receiver) continue;
        const report = await track.receiver.getStats();
        for (const s of report.values()) {
          if (s.type === 'inbound-rtp') {
            const row = {
              identity: p.identity,
              source: pub.source,
              bytes: s.bytesReceived,
              packets: s.packetsReceived,
            };
            if (s.kind === 'audio') {
              out.audio.push({
                ...row,
                level: s.audioLevel ?? 0,
                energy: s.totalAudioEnergy ?? 0,
                samples: s.totalSamplesReceived ?? 0,
              });
            } else {
              out.video.push({
                ...row,
                framesDecoded: s.framesDecoded ?? 0,
                framesReceived: s.framesReceived ?? 0,
                width: s.frameWidth ?? 0,
              });
            }
          }
          if (s.type === 'transport' && s.selectedCandidatePairId) {
            const pair = report.get(s.selectedCandidatePairId);
            const local = pair && report.get(pair.localCandidateId);
            const remote = pair && report.get(pair.remoteCandidateId);
            if (local && remote) {
              out.pair = {
                local: local.protocol,
                remote: remote.protocol,
                localType: local.candidateType,
                remoteType: remote.candidateType,
              };
            }
          }
        }
      }
    }
    return out;
  },
};
