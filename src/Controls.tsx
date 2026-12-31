import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Bell, BellOff, BellRing, Clock, Cloud, Code2, Copy, Download, Link2, MessageCircle, Mic, MicOff, MonitorUp, Radio, Send, Settings2, SmilePlus, Video, VideoOff, Volume2, VolumeX, X, Zap } from 'lucide-react';
import { colors, emojis, reactionOptions, statuses, type ChatMessage, type Profile, type RoomInfo } from './model';
import { AvatarIcon } from './People';
import type { InstallPlatform } from './useInstall';
import type { PushPermissionState } from './usePush';

type DockProps={mic:boolean;camera:boolean;sharing:boolean;toggleMic:()=>void;toggleCamera:()=>void;toggleShare:()=>void;onReact:(emoji:string)=>void;chat:boolean;onChat:()=>void;onProfile:()=>void;onInvite:()=>void};
export function Dock(p:DockProps){
  const [reactions,setReactions]=useState(false);
  useEffect(()=>{if(!reactions)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape')setReactions(false);};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close);},[reactions]);
  const buttons=[
    {label:'Mic',title:p.mic?'Mute microphone':'Unmute microphone',Icon:p.mic?Mic:MicOff,onClick:p.toggleMic,on:p.mic,off:!p.mic},
    {label:'Camera',title:p.camera?'Turn camera off':'Turn camera on',Icon:p.camera?Video:VideoOff,onClick:p.toggleCamera,on:p.camera,off:!p.camera},
    {label:'Share',title:p.sharing?'Stop screen sharing':'Share screen',Icon:MonitorUp,onClick:p.toggleShare,on:p.sharing},
    {label:'React',title:'Emoji reactions',Icon:SmilePlus,onClick:()=>setReactions(!reactions),on:reactions},
    {label:'Chat',title:'Open chat',Icon:MessageCircle,onClick:p.onChat,on:p.chat},
    {label:'Profile',title:'Edit profile',Icon:Settings2,onClick:p.onProfile},
  ];
  return <div className="dock-toolbar" aria-label="Office controls"><div className="dock">
    {buttons.map(({label,title,Icon,onClick,on,off},i)=><div className={`dock-item dock-${label.toLowerCase()}`} key={label}>{i===3&&<span className="dock-sep"/>}<button className={`${on?'active':''} ${off?'media-off':''}`} title={title} aria-label={title} aria-pressed={on} onClick={onClick}><span className="dock-icon"><Icon size={19}/></span><span>{label}</span></button>{label==='React'&&reactions&&<div className="reaction-menu">{reactionOptions.map(emoji=><button key={emoji} title={`React ${emoji}`} onClick={()=>{p.onReact(emoji);setReactions(false);}}>{emoji}</button>)}</div>}</div>)}
    <span className="dock-sep last"/><button className="invite-button" onClick={p.onInvite}><Link2 size={16}/><span>Invite</span></button>
  </div></div>;
}

export function Modal({title,subtitle,icon,children,close,dismissible=true}:{title:string;subtitle:string;icon:ReactNode;children:ReactNode;close:()=>void;dismissible?:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{dialog.current?.showModal();},[]);
  return <dialog ref={dialog} className="modal" onCancel={e=>{e.preventDefault();if(dismissible)close();}} onClick={e=>{if(dismissible&&e.target===e.currentTarget)close();}} aria-labelledby="dialog-title"><div className="modal-inner">{dismissible&&<button className="close-button" aria-label="Close dialog" onClick={close}><X size={19}/></button>}<div className="modal-icon">{icon}</div><h2 id="dialog-title">{title}</h2><p>{subtitle}</p>{children}</div></dialog>;
}

export function ProfileModal({value,save,close,joining=false,inviteHost,inviteRoomTitle}:{value:Profile;save:(p:Profile)=>void;close:()=>void;joining?:boolean;inviteHost?:string;inviteRoomTitle?:string}) {
  const [profile,setProfile]=useState(value);
  const joinSubtitle = inviteHost
    ? `${inviteHost} invited you to ${inviteRoomTitle || 'their room'}. Enter your name to continue to the lobby.`
    : inviteRoomTitle
      ? `You’re invited to ${inviteRoomTitle}. Enter your name to continue to the lobby.`
      : 'Enter your name to continue to the Olympia Academy lobby.';
  return <Modal title={joining?'Welcome to Olympia Academy':'Edit your profile'} subtitle={joining?joinSubtitle:'Make yourself at home in Olympia Academy.'} icon={<Settings2 size={22}/>} close={close} dismissible={!joining}>
    <form className="profile-form" onSubmit={e=>{e.preventDefault();const name=profile.name.trim();if(name)save({...profile,name,role:profile.role.trim()});}}>
      <div className="profile-preview"><AvatarIcon person={profile} status/><div><strong>{profile.name.trim()||'Your name'}</strong><small>{profile.role.trim()||profile.status}</small></div></div>
      <div className="form-grid"><label>Display name<input autoFocus={joining} required maxLength={32} placeholder="Your name" value={profile.name} onChange={e=>setProfile({...profile,name:e.target.value})}/></label><label>Role (optional)<input maxLength={46} placeholder="e.g. Designer, Engineer" value={profile.role} onChange={e=>setProfile({...profile,role:e.target.value})}/></label></div>
      <label>Status<select value={profile.status} onChange={e=>setProfile({...profile,status:e.target.value})}>{statuses.map(s=><option key={s}>{s}</option>)}</select></label>
      <fieldset><legend>Avatar color</legend><div className="swatches">{colors.map(color=><button key={color} type="button" aria-label={`Color ${color}`} aria-pressed={profile.color===color} style={{background:color}} onClick={()=>setProfile({...profile,color})}/>)}</div></fieldset>
      <fieldset><legend>Avatar emoji</legend><div className="emoji-pick">{emojis.map(emoji=><button key={emoji} type="button" aria-pressed={profile.emoji===emoji} onClick={()=>setProfile({...profile,emoji})}>{emoji}</button>)}</div></fieldset>
      <button className="primary-button" type="submit" disabled={!profile.name.trim()}>{joining?'Continue to lobby':'Save profile'}</button>
    </form>
  </Modal>;
}

export function CloudModal({mode,close}:{mode:string;close:()=>void}){
  return <Modal title="Cloudflare Ready" subtitle="Deploy Olympia Academy to Cloudflare Workers to bring everyone into the same space." icon={<Cloud size={23}/>} close={close}>
    <div className="deploy-summary"><div><Radio size={16}/><strong>Connection mode</strong><span>{mode==='live'?'Live WebSocket':mode==='connecting'?'Connecting…':'Local preview'}</span></div><div><Zap size={16}/><strong>Durable Object</strong><code>OFFICE_ROOM → OfficeRoom</code></div><div><Code2 size={16}/><strong>Static assets</strong><code>./dist → ASSETS</code></div></div>
    <p>{mode==='live'?'Your room is connected. Presence, chat and reactions sync in real time.':'Deploy to Cloudflare Workers to synchronize presence, chat and reactions across browsers.'}</p>
    <pre className="deploy-code">npm run build{'\n'}npx wrangler login{'\n'}npm run deploy</pre>
  </Modal>;
}

export function InviteModal({url,copy,close,roomTitle}:{url:string;copy:()=>void;close:()=>void;roomTitle?:string}){
  return <Modal title={roomTitle?`Invite to ${roomTitle}`:'Invite a teammate'} subtitle="Anyone who opens this link lands in the lobby, where they can preview your room and step inside." icon={<Link2 size={23}/>} close={close}><div className="invite-form"><input value={url} readOnly aria-label="Room invitation link" onFocus={e=>e.target.select()}/><button className="primary-button" onClick={copy}><Copy size={16}/> Copy link</button></div></Modal>;
}

const installSteps:Record<InstallPlatform,{heading:string;steps:string[];note?:string}>={
  'ios-safari':{
    heading:'Install on iPhone or iPad',
    steps:['Tap the Share button in Safari’s toolbar.','Scroll down and tap “Add to Home Screen”, then tap “Add”.'],
  },
  'ios-other':{
    heading:'Install on iPhone or iPad',
    steps:['Tap the Share button in your browser’s toolbar.','Tap “Add to Home Screen”, then tap “Add”.'],
    note:'If you don’t see “Add to Home Screen”, open Olympia Academy in Safari and repeat the steps above.',
  },
  'macos-safari':{
    heading:'Install on macOS Safari',
    steps:['In Safari’s menu bar, choose File → “Add to Dock…” (or click the Share button).','Click “Add” to keep Olympia Academy in your Dock as its own window.'],
  },
  'chromium-android':{
    heading:'Install on Android',
    steps:['Tap your browser’s menu button (⋮) in the top-right corner.','Tap “Install app” or “Add to Home screen”, then confirm.'],
    note:'If you already installed Olympia, open it from your home screen. In-app browsers (like Slack/Gmail/WhatsApp) block one-tap install — open in Chrome for automatic install.',
  },
  'chromium-desktop':{
    heading:'Install on Desktop',
    steps:['Open your browser menu (⋮ or ⋯) and choose “Cast, save, and share” → “Install Olympia Academy…” (or “Apps” → “Install Olympia Academy” in Edge).','Confirm “Install” to open Olympia Academy in its own standalone window.'],
    note:'Already installed? Launch Olympia Academy from your apps/dock, or use the “Open in app” icon in your browser’s address bar.',
  },
  'firefox-android':{
    heading:'Install on Firefox for Android',
    steps:['Tap the menu button (⋮) in Firefox.','Tap “Install” (or “Add app to Home screen”).'],
  },
  'firefox-desktop':{
    heading:'Install on Desktop',
    steps:['Desktop Firefox doesn’t support one-click web app installation natively.','Open Olympia Academy in Chrome, Edge, or Safari (macOS) to install it as a standalone app.'],
  },
  other:{
    heading:'Install Olympia Academy',
    steps:['Open your browser menu and look for “Install app”, “Add to Dock”, or “Add to Home Screen”.','Confirm to launch Olympia Academy in its own window.'],
  },
};

export function InstallModal({canPrompt,platform,onInstall,close}:{canPrompt:boolean;platform:InstallPlatform;onInstall:()=>void;close:()=>void}){
  const guide=installSteps[platform];
  return <Modal title="Install Olympia Academy" subtitle="Launch Olympia Academy in its own window right from your dock, taskbar, or home screen." icon={<Download size={22}/>} close={close}>
    {canPrompt?(
      <div className="install-modal-actions">
        <button className="primary-button" onClick={onInstall}><Download size={16}/> Install Olympia Academy now</button>
      </div>
    ):(
      <>
        <div className="install-steps">
          <strong>{guide.heading}</strong>
          <ol>{guide.steps.map((step,i)=><li key={i}><span>{i+1}</span><p>{step}</p></li>)}</ol>
        </div>
        {guide.note&&<p className="install-note">{guide.note}</p>}
      </>
    )}
  </Modal>;
}

export function NotificationsModal({
  supported,
  needsIosInstall,
  permission,
  swVersion,
  rooms,
  isSubscribed,
  busyRoomId,
  testingRoomId,
  delayCountdown,
  testDiagnostic,
  soundOn,
  onToggleSound,
  onPreviewSound,
  onDirectOsTest,
  onToggle,
  onTest,
  close,
}:{
  supported:boolean;
  needsIosInstall:boolean;
  permission:PushPermissionState;
  swVersion:string|null;
  rooms:RoomInfo[];
  isSubscribed:(roomId:string)=>boolean;
  busyRoomId:string|null;
  testingRoomId:string|null;
  delayCountdown:number;
  testDiagnostic:string|null;
  soundOn:boolean;
  onToggleSound:()=>void;
  onPreviewSound:()=>void;
  onDirectOsTest:()=>void;
  onToggle:(room:RoomInfo)=>void;
  onTest:(room:RoomInfo,delaySeconds?:number)=>void;
  close:()=>void;
}){
  return <Modal
    title="Desktop alerts & audio"
    subtitle="Receive native desktop notifications outside the app when someone enters or posts, plus subtle audio chimes."
    icon={<BellRing size={22}/>}
    close={close}
  >
    <div className="push-room-row sound-pref-row">
      <div className="push-room-info">
        <strong>Audio chimes</strong>
        <small>{soundOn?'Chimes on for joins, chat, reactions & alerts':'All sound effects muted'}</small>
      </div>
      <div className="push-room-actions">
        <button
          type="button"
          className="secondary-button push-test-btn"
          onClick={onPreviewSound}
          title="Preview notification chime"
        >
          <Volume2 size={13}/><span>Preview</span>
        </button>
        <button
          type="button"
          className={soundOn?'secondary-button':'primary-button'}
          onClick={onToggleSound}
        >
          {soundOn?<VolumeX size={14}/>:<Volume2 size={14}/>}
          <span>{soundOn?'Mute':'Unmute'}</span>
        </button>
      </div>
    </div>

    <div className="push-status-row">
      <div className="push-status-chips">
        <span className={`push-status-chip ${permission==='granted'?'ok':''}`}>
          Permission: {permission}
        </span>
        {swVersion&&<span className="push-status-chip ok">{swVersion}</span>}
      </div>
      {supported&&permission!=='denied'&&(
        <button
          type="button"
          className="secondary-button push-test-btn"
          onClick={onDirectOsTest}
          title="Trigger a native OS desktop banner directly"
        >
          <BellRing size={13}/><span>OS test</span>
        </button>
      )}
    </div>

    {!supported?(
      <div className="push-banner">
        <BellOff size={17}/>
        <div>
          <strong>{needsIosInstall?'Install to Home Screen for iOS Push':'Push notifications unavailable'}</strong>
          <p>{needsIosInstall?'On iPhone and iPad, tap Share → “Add to Home Screen”, open Olympia Academy from your Home Screen, and enable alerts there.':'This browser does not support Web Push notifications. Try Chrome, Edge, Firefox, or Safari.'}</p>
        </div>
      </div>
    ):permission==='denied'?(
      <div className="push-banner warn">
        <BellOff size={17}/>
        <div>
          <strong>Notifications are blocked</strong>
          <p>Allow notifications for this site in your browser’s site settings, then reload to subscribe.</p>
        </div>
      </div>
    ):null}

    {testDiagnostic&&(
      <div className="push-banner diag">
        <BellRing size={17}/>
        <div>
          <strong>Desktop alert check</strong>
          <p>{testDiagnostic}</p>
        </div>
      </div>
    )}

    {rooms.length>0?(
      <div className="push-room-list">
        {rooms.map(room=>{
          const active=isSubscribed(room.id);
          const busy=busyRoomId===room.id;
          const testing=testingRoomId===room.id;
          return <div className="push-room-row" key={room.id}>
            <div className="push-room-info">
              <strong>{room.title}</strong>
              <small>{active?'Desktop alerts on · joins & room chat':room.hostName?`Hosted by ${room.hostName}`:'Alerts off'}</small>
            </div>
            <div className="push-room-actions">
              {active&&<>
                <button
                  type="button"
                  className="secondary-button push-test-btn"
                  disabled={testing||busy}
                  onClick={()=>onTest(room,0)}
                  title="Send a Web Push notification now"
                >
                  <Send size={13}/><span>{testing&&delayCountdown===0?'Sending…':'Test'}</span>
                </button>
                <button
                  type="button"
                  className="secondary-button push-test-btn"
                  disabled={testing||busy}
                  onClick={()=>onTest(room,5)}
                  title="Send a Web Push in 5 seconds so you can switch to another app"
                >
                  <Clock size={13}/><span>{testing&&delayCountdown>0?`${delayCountdown}s…`:'In 5s'}</span>
                </button>
              </>}
              <button
                type="button"
                className={active?'secondary-button':'primary-button'}
                disabled={!supported||permission==='denied'||busy}
                onClick={()=>onToggle(room)}
              >
                {active?<BellOff size={14}/>:<Bell size={14}/>}
                <span>{busy?'Saving…':active?'Mute':'Notify me'}</span>
              </button>
            </div>
          </div>;
        })}
      </div>
    ):(
      <div className="push-empty">Create or join a room first, then enable desktop alerts for it here.</div>
    )}
  </Modal>;
}

export function Chat({messages,send,close,localId}:{messages:ChatMessage[];send:(text:string,scope:'room'|'nearby')=>void;close:()=>void;localId:string}) {
  const [scope,setScope]=useState<'room'|'nearby'>('room'),[draft,setDraft]=useState('');
  const list=useRef<HTMLDivElement>(null);
  const visible=messages.filter(m=>m.scope===scope);
  useEffect(()=>{if(list.current)list.current.scrollTop=list.current.scrollHeight;},[visible.length,scope]);
  return <section className="chat-drawer" aria-label="Office chat"><div className="chat-title"><MessageCircle size={17}/><h2>Office chat</h2><button className="close-button" onClick={close} aria-label="Close chat"><X size={17}/></button></div><div className="chat-tabs" aria-label="Chat channels"><button aria-pressed={scope==='room'} onClick={()=>setScope('room')}>Room</button><button aria-pressed={scope==='nearby'} onClick={()=>setScope('nearby')}>Nearby</button></div><div ref={list} className="chat-log" role="log">{visible.length?visible.map(m=><div key={m.id} className={`chat-bubble ${m.sender===localId?'own':''}`}><strong>{m.sender===localId?'You':m.name}</strong><p>{m.text}</p></div>):<div className="chat-empty"><MessageCircle size={25}/><strong>Start a conversation</strong><span>{scope==='room'?'Say hello to everyone on this floor.':'Only people in your audio range receive these messages.'}</span></div>}</div><form className="chat-form" onSubmit={e=>{e.preventDefault();if(draft.trim()){send(draft,scope);setDraft('');}}}><input autoFocus value={draft} onChange={e=>setDraft(e.target.value)} placeholder="Write a message…" aria-label="Write a message" maxLength={500}/><button className="primary-button" aria-label="Send message" disabled={!draft.trim()}><ArrowUp size={18}/></button></form></section>;
}
