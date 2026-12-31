import { AudioLines, BellRing, CircleHelp, LockKeyhole, Maximize, Maximize2, Mic, MicOff, Music, Phone, PhoneCall, PhoneOff, Radio, Users, Volume2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { acoustic, floors, signal, type Avatar, type CallInfo, type RoomMember } from './model';
import type { PeerConnState } from './useMedia';

function formatLastSeen(ts: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function AvatarIcon({person, status=false}:{person:{emoji:string;color:string;status:string};status?:boolean}) {
  return <span className="person-avatar" style={{background:person.color}}>{person.emoji}{status&&<i className={`status-dot ${person.status.toLowerCase().replaceAll(' ','-')}`}/>}</span>;
}

export function MediaElement({stream,volume=1,video=false,muted=false,onAutoplayBlocked,retryTick=0}:{stream:MediaStream;volume?:number;video?:boolean;muted?:boolean;onAutoplayBlocked?:()=>void;retryTick?:number}) {
  const ref=useRef<HTMLMediaElement|null>(null);
  useEffect(()=>{
    const el=ref.current;if(!el)return;
    el.srcObject=stream;
    void el.play().catch((err)=>{if(!muted&&err?.name==='NotAllowedError')onAutoplayBlocked?.();});
    return()=>{el.srcObject=null;};
  },[stream,video,muted,retryTick,onAutoplayBlocked]);
  useEffect(()=>{
    const el=ref.current;if(!el||video)return;
    try{el.volume=Math.max(0,Math.min(1,volume));}catch{/* iOS volume is read-only */}
  },[volume,video]);
  return video?<video ref={el=>{ref.current=el;}} autoPlay playsInline muted={muted}/>:<audio ref={el=>{ref.current=el;}} autoPlay muted={muted}/>;
}

export function ExpandableVideo({stream,title,subtitle}:{stream:MediaStream;title:string;subtitle:string}) {
  const [open,setOpen]=useState(false);
  const dialogRef=useRef<HTMLDialogElement|null>(null);
  useEffect(()=>{
    const el=dialogRef.current;
    if(open&&el&&!el.open) el.showModal();
  },[open]);
  return <>
    <button type="button" className="video-expand" title={`Expand ${title}`} aria-label={`Expand ${title} – ${subtitle}`} onClick={()=>setOpen(true)}>
      <MediaElement stream={stream} video muted/>
      <Maximize2 size={14} className="video-expand-icon"/>
    </button>
    {open&&createPortal(
      <dialog ref={dialogRef} className="video-dialog" aria-label={`${title} – ${subtitle}`} onClose={()=>setOpen(false)} onClick={e=>{if(e.target===e.currentTarget)dialogRef.current?.close();}}>
        <header>
          <strong>{title}</strong>
          <span>{subtitle}</span>
          <button type="button" title="Full screen" aria-label="Full screen" onClick={()=>{
            const videoEl=dialogRef.current?.querySelector('video') as (HTMLVideoElement&{webkitEnterFullscreen?:()=>void})|null;
            if(videoEl){if(videoEl.requestFullscreen)void videoEl.requestFullscreen().catch(()=>{});else videoEl.webkitEnterFullscreen?.();}
          }}><Maximize size={15}/></button>
          <button type="button" title="Close" aria-label="Close" onClick={()=>dialogRef.current?.close()}><X size={16}/></button>
        </header>
        <MediaElement stream={stream} video muted/>
      </dialog>,
      document.body
    )}
  </>;
}

export function People({
  local,
  peers,
  allRoomPeers = [],
  members = [],
  onMove,
  onWalkTo,
  streams,
  localStream,
  peerStates = {},
  hasTurn = false,
  call = null,
  onCall,
  onHangup,
}: {
  local: Avatar;
  peers: Avatar[];
  allRoomPeers?: Avatar[];
  members?: RoomMember[];
  onMove: (x: number, y: number) => void;
  onWalkTo?: (person: Avatar) => void;
  streams: Record<string, MediaStream>;
  localStream: MediaStream | null;
  peerStates?: Record<string, PeerConnState>;
  hasTurn?: boolean;
  call?: CallInfo | null;
  onCall?: (target: { id: string; name: string }) => void;
  onHangup?: (callId: string) => void;
}) {
  const [audioBlocked,setAudioBlocked]=useState(false);
  const [audioRetryTick,setAudioRetryTick]=useState(0);
  const handleAudioBlocked=useCallback(()=>{setAudioBlocked(true);},[]);
  const unlockAudio=useCallback(()=>{setAudioBlocked(false);setAudioRetryTick(t=>t+1);},[]);
  useEffect(()=>{
    if(!audioBlocked)return;
    const retry=()=>unlockAudio();
    window.addEventListener('pointerdown',retry,{once:true});
    window.addEventListener('keydown',retry,{once:true});
    return()=>{window.removeEventListener('pointerdown',retry);window.removeEventListener('keydown',retry);};
  },[audioBlocked,unlockAudio]);

  const activeCallPeerId =
    call?.status === 'active'
      ? call.callerId === local.id
        ? call.calleeId
        : call.callerId
      : null;
  const ringingPeerId =
    call?.status === 'ringing'
      ? call.callerId === local.id
        ? call.calleeId
        : call.callerId
      : null;

  const offFloorPeers=allRoomPeers.filter(p=>p.floor!==local.floor);
  const listPeople=[local,...peers,...offFloorPeers];
  const onlineIds = new Set(listPeople.map((p) => p.id));
  const offlineMembers = members.filter((m) => !onlineIds.has(m.id));
  const allOtherPeers = [...peers, ...offFloorPeers];
  const connected = allOtherPeers
    .map((person) => {
      const direct = Boolean(activeCallPeerId) && person.id === activeCallPeerId;
      const prox = signal(local, person);
      const volume = direct ? 100 : prox;
      return { person, volume, direct };
    })
    .filter(({ volume }) => volume > 0)
    .sort((a, b) => Number(b.direct) - Number(a.direct) || b.volume - a.volume);
  return <aside className="sidebar">
    <section className="team-panel panel">
      <div className="panel-header"><div className="panel-icon"><Users size={17}/></div><h2>People</h2><span className="online-count"><i/>{peers.length+offFloorPeers.length+1} online</span></div>
      <div className="people-list">{listPeople.map(person=>{
        const self=person.id===local.id;
        const offFloor=person.floor!==local.floor;
        const isInCallWith = person.id === activeCallPeerId;
        const isRingingWith = person.id === ringingPeerId;
        const sub=offFloor?(person.role?`${floors[person.floor].name} · ${person.role}`:floors[person.floor].name):(person.role||person.status);
        const np = person.nowPlaying;
        const npLabel = np ? (np.artist ? `${np.title} — ${np.artist}` : np.title) : '';
        return <div className="person-block" key={person.id}>
          <div className="person-row-wrap">
            <button className="person-row" title={self?person.status:offFloor?`Go to ${floors[person.floor].name} · ${person.name}`:`Walk to ${person.name}`} onClick={()=>{if(self)return;if(onWalkTo)onWalkTo(person);else onMove(person.x,person.y);}} disabled={self}>
              <AvatarIcon person={person} status/>
              <span className="person-info"><strong>{person.name||'Guest'} {self&&<em>You</em>}</strong><small>{sub}</small></span>
              {person.mic?<Mic size={15} className={(isInCallWith || signal(local,person)>0)?'mic-live':''}/>:<MicOff size={15}/>}
            </button>
            {!self && onCall && (
              isInCallWith && call && onHangup ? (
                <button type="button" className="person-call-btn active" title={`Hang up call with ${person.name}`} aria-label={`Hang up call with ${person.name}`} onClick={() => onHangup(call.id)}>
                  <PhoneOff size={14}/>
                </button>
              ) : (
                <button
                  type="button"
                  className={`person-call-btn${isRingingWith ? ' ringing' : ''}`}
                  title={isRingingWith ? `Ringing ${person.name}…` : call ? 'Already in a call' : `Call ${person.name}`}
                  aria-label={`Call ${person.name}`}
                  disabled={Boolean(call && !isRingingWith)}
                  onClick={() => onCall(person)}
                >
                  {isRingingWith ? <PhoneCall size={14}/> : <Phone size={14}/>}
                </button>
              )
            )}
          </div>
          {np && (
            np.url ? (
              <a
                className="now-playing-pill"
                href={np.url}
                target="_blank"
                rel="noopener noreferrer"
                title={`Listening on Spotify: ${npLabel}`}
              >
                {np.albumArt ? <img src={np.albumArt} alt="" className="np-art" /> : <Music size={12} />}
                <span>{npLabel}</span>
              </a>
            ) : (
              <div className="now-playing-pill" title={`Listening: ${npLabel}`}>
                {np.albumArt ? <img src={np.albumArt} alt="" className="np-art" /> : <Music size={12} />}
                <span>{npLabel}</span>
              </div>
            )
          )}
        </div>;
      })}
      {offlineMembers.length > 0 && (
        <>
          <div className="roster-divider"><span>Offline · {offlineMembers.length}</span></div>
          {offlineMembers.map((member) => {
            const isRingingWith = member.id === ringingPeerId;
            const sub = member.pushEnabled
              ? `Push alerts on · ${formatLastSeen(member.lastSeenAt)}`
              : `Offline · ${formatLastSeen(member.lastSeenAt)}`;
            return (
              <div className="person-row-wrap offline" key={member.id}>
                <div className="person-row offline-row" title={sub}>
                  <AvatarIcon person={{ emoji: member.emoji, color: member.color, status: 'offline' }} />
                  <span className="person-info">
                    <strong>{member.name || 'Guest'}</strong>
                    <small>{sub}</small>
                  </span>
                  {member.pushEnabled && <BellRing size={13} className="member-push-icon" aria-label="Push alerts enabled" />}
                </div>
                {onCall && (
                  <button
                    type="button"
                    className={`person-call-btn${isRingingWith ? ' ringing' : ''}`}
                    title={
                      isRingingWith
                        ? `Ringing ${member.name} via push…`
                        : call
                          ? 'Already in a call'
                          : member.pushEnabled
                            ? `Call ${member.name} (rings via push notification)`
                            : `Call ${member.name} (offline — push notifications not enabled)`
                    }
                    aria-label={`Call ${member.name}`}
                    disabled={Boolean(call && !isRingingWith)}
                    onClick={() => onCall(member)}
                  >
                    {isRingingWith ? <PhoneCall size={14} /> : <Phone size={14} />}
                  </button>
                )}
              </div>
            );
          })}
        </>
      )}
      </div>
    </section>
    <section className="near-panel panel">
      <div className="panel-header"><div className="panel-icon violet"><Radio size={17}/></div><h2>{activeCallPeerId ? 'Audio & Call' : 'Nearby audio'}</h2><span className="near-count">{connected.length}</span></div>
      <div className="near-content">
        {acoustic(local)&&<div className="private-label"><LockKeyhole size={13}/> Private acoustic zone</div>}
        {audioBlocked&&<button type="button" className="audio-unlock-button" onClick={unlockAudio}><Volume2 size={14}/> Tap to enable audio</button>}
        {!connected.length&&<div className="near-empty">No one in range yet. Walk over to a teammate or press the phone icon to call.</div>}
        {connected.map(({person,volume,direct})=>{
          const rawState=peerStates[person.id]??'connecting';
          const connLabel=rawState==='connected'?'Live':rawState==='failed'?(hasTurn?'Connection failed':'NAT blocked (needs TURN)'):rawState==='disconnected'?'Reconnecting…':'Connecting…';
          return <div className={`peer-card${direct ? ' direct-call' : ''}`} key={person.id}>
            {streams[person.id]&&(person.camera||person.sharing)&&<div className="peer-video"><ExpandableVideo stream={streams[person.id]} title={person.name} subtitle={person.sharing?'Sharing screen':'Camera'}/></div>}
            {streams[person.id]&&<MediaElement stream={streams[person.id]} volume={volume/100} onAutoplayBlocked={handleAudioBlocked} retryTick={audioRetryTick}/>}
            <div className="peer-line"><AvatarIcon person={person}/><strong>{person.name.split(' ')[0]}</strong>{direct ? <PhoneCall size={14} className="call-live-icon"/> : <AudioLines size={15}/>}<span>{direct ? 'Direct' : `${volume}%`}</span></div>
            <div className="volume-track"><span style={{width:`${volume}%`}}/></div>
            <div className="peer-meta">
              <span className={`conn-badge ${rawState}`}>{connLabel}</span>
              {direct && call && onHangup && (
                <button type="button" className="peer-hangup-btn" onClick={() => onHangup(call.id)}>
                  <PhoneOff size={12}/> End
                </button>
              )}
            </div>
          </div>;
        })}
        {localStream&&(local.camera||local.sharing)&&<div className="peer-card"><div className="peer-video"><ExpandableVideo stream={localStream} title="You" subtitle={local.sharing?'Your screen':'Your camera'}/></div><div className="local-label">Your {local.sharing?'screen':'camera'}</div></div>}
      </div>
    </section>
    <section className="tip-panel"><CircleHelp size={17}/><div><strong>First time here?</strong><p>Use <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrow keys to move, or press the phone icon next to anyone to start a direct call.</p></div></section>
  </aside>;
}
