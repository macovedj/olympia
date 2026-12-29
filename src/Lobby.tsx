import { useState } from 'react';
import { ArrowRight, Bell, BellRing, Building2, Copy, DoorOpen, Link2, Plus, Presentation, RefreshCw, Sparkles, Sun, Users, X } from 'lucide-react';
import { AvatarIcon } from './People';
import { floors, type Floor, type LiveRoomStatus, type Profile, type RoomInfo } from './model';

const floorIcons = { office: Building2, rooftop: Sun, hall: Presentation };

type LobbyProps = {
  profile: Profile;
  invitedRoom: RoomInfo | null;
  defaultFloor: Floor;
  savedRooms: RoomInfo[];
  liveStatuses: Record<string, LiveRoomStatus>;
  refreshing: boolean;
  onRefresh: () => void;
  onEnterRoom: (room: RoomInfo) => void;
  onCreateRoom: (title: string, floor: Floor, action: 'enter' | 'copy') => void;
  onCopyInvite: (room: RoomInfo) => void;
  onRemoveRoom: (roomId: string) => void;
  isPushSubscribed: (roomId: string) => boolean;
  pushBusyRoomId: string | null;
  onTogglePush: (room: RoomInfo) => void;
};

export function Lobby({
  profile,
  invitedRoom,
  defaultFloor,
  savedRooms,
  liveStatuses,
  refreshing,
  onRefresh,
  onEnterRoom,
  onCreateRoom,
  onCopyInvite,
  onRemoveRoom,
  isPushSubscribed,
  pushBusyRoomId,
  onTogglePush,
}: LobbyProps) {
  const [newTitle, setNewTitle] = useState('');
  const [newFloor, setNewFloor] = useState<Floor>(defaultFloor);

  const invitedLive = invitedRoom ? liveStatuses[invitedRoom.id] : undefined;
  const invitedTitle = invitedRoom ? invitedLive?.title || invitedRoom.title : '';
  const invitedHost = invitedRoom ? invitedLive?.hostName || invitedRoom.hostName : '';
  const invitedPeers = invitedLive?.peers ?? [];
  const invitedCount = invitedLive?.count ?? 0;
  const InvitedFloorIcon = invitedRoom ? floorIcons[invitedRoom.floor] : Building2;

  const otherRooms = invitedRoom ? savedRooms.filter((r) => r.id !== invitedRoom.id) : savedRooms;
  const hasAnyListedRoom = Boolean(invitedRoom) || otherRooms.length > 0;
  const firstName = profile.name.trim().split(' ')[0];
  const defaultNewTitle = firstName ? `${firstName}'s Room` : 'My Office';
  const invitedHostFirst = invitedRoom && invitedHost ? invitedHost.split(' ')[0] : '';

  const resolvedRoomForEnter = (room: RoomInfo): RoomInfo => {
    const live = liveStatuses[room.id];
    return {
      ...room,
      title: live?.title || room.title,
      hostName: live?.hostName || room.hostName,
    };
  };

  const handleCreate = (action: 'enter' | 'copy') => {
    const title = newTitle.trim() || defaultNewTitle;
    onCreateRoom(title, newFloor, action);
    setNewTitle('');
  };

  return (
    <main className="workspace lobby">
      <div className="workspace-heading">
        <div>
          <div className="eyebrow">
            <span />
            <DoorOpen size={13} /> OLYMPIA ACADEMY LOBBY
          </div>
          <h1>
            {invitedRoom
              ? invitedHost
                ? `${invitedHost} invited you`
                : 'You’re invited'
              : firstName
                ? `Welcome, ${firstName}`
                : 'Olympia Academy'}
          </h1>
          <p>
            {invitedRoom
              ? 'Preview the host’s room before stepping inside, or create your own room to invite them over.'
              : 'Create your own room to get started and share an invite link with anyone you’d like to join.'}
          </p>
        </div>
        {hasAnyListedRoom && (
          <button
            type="button"
            className={`mode-pill lobby-refresh ${refreshing ? 'spinning' : ''}`}
            onClick={onRefresh}
            title="Refresh room activity"
          >
            <RefreshCw size={12} />
            {refreshing ? 'Refreshing…' : 'Live lobby'}
          </button>
        )}
      </div>

      <div className={`lobby-grid ${invitedRoom ? '' : 'single'}`}>
        {invitedRoom && (
          <section className="panel lobby-card lobby-featured" aria-label="Host room">
            <div className="lobby-card-top">
              <span className="lobby-badge host">
                {invitedHost ? `HOSTED BY ${invitedHost.toUpperCase()}` : 'HOST’S ROOM'}
              </span>
              <span className={`lobby-occupancy ${invitedCount > 0 ? 'active' : ''}`}>
                <i />
                {invitedLive?.offline
                  ? 'Local preview'
                  : invitedCount === 1
                    ? '1 person inside'
                    : `${invitedCount} people inside`}
              </span>
            </div>

            <div className="lobby-featured-head">
              <h2>{invitedTitle}</h2>
              <div className="lobby-meta-row">
                <span>
                  <InvitedFloorIcon size={13} /> {floors[invitedRoom.floor].name}
                </span>
                {invitedHost && (
                  <span>
                    <Users size={13} /> Host: {invitedHost}
                  </span>
                )}
                <code>{invitedRoom.id}</code>
              </div>
            </div>

            <div className="lobby-presence-box">
              <div className="lobby-presence-label">WHO’S INSIDE RIGHT NOW</div>
              {invitedPeers.length > 0 ? (
                <div className="lobby-peer-list">
                  {invitedPeers.map((peer) => (
                    <div className="lobby-peer-chip" key={peer.id}>
                      <AvatarIcon person={peer} status />
                      <div>
                        <strong>{peer.name}</strong>
                        <small>{peer.role || peer.status} · {floors[peer.floor].name}</small>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="lobby-presence-empty">
                  {invitedLive?.offline
                    ? 'Running in local preview. Step inside to explore the office.'
                    : 'No one is inside yet. Enter now to open the room.'}
                </div>
              )}
            </div>

            <div className="lobby-actions">
              <button
                type="button"
                className="primary-button lobby-enter-btn"
                onClick={() => onEnterRoom(resolvedRoomForEnter(invitedRoom))}
              >
                <DoorOpen size={16} />
                <span>Enter {invitedHostFirst ? `${invitedHostFirst}’s room` : 'room'}</span>
                <ArrowRight size={15} />
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => onCopyInvite(resolvedRoomForEnter(invitedRoom))}
              >
                <Copy size={15} />
                <span>Copy link</span>
              </button>
              <button
                type="button"
                className={`secondary-button push-chip-btn ${isPushSubscribed(invitedRoom.id) ? 'on' : ''}`}
                disabled={pushBusyRoomId === invitedRoom.id}
                onClick={() => onTogglePush(resolvedRoomForEnter(invitedRoom))}
                title={isPushSubscribed(invitedRoom.id) ? 'Mute notifications for this room' : 'Get notified when someone enters or chats'}
              >
                {isPushSubscribed(invitedRoom.id) ? <BellRing size={15} /> : <Bell size={15} />}
                <span>{pushBusyRoomId === invitedRoom.id ? 'Saving…' : isPushSubscribed(invitedRoom.id) ? 'Alerts on' : 'Notify me'}</span>
              </button>
            </div>
          </section>
        )}

        <section className={`panel lobby-card lobby-create ${invitedRoom ? '' : 'lobby-featured'}`} aria-label="Create your own room">
          <div className="lobby-create-head">
            <div className="panel-icon violet">
              <Sparkles size={17} />
            </div>
            <div>
              <h2>Create your own room</h2>
              <p>
                {invitedHostFirst
                  ? `Start your own space and send an invite link back to ${invitedHostFirst}.`
                  : 'Create a private space for your team and invite others with a link.'}
              </p>
            </div>
          </div>

          <form
            className="lobby-create-form"
            onSubmit={(e) => {
              e.preventDefault();
              handleCreate('enter');
            }}
          >
            <label>
              Room name
              <input
                maxLength={48}
                placeholder={defaultNewTitle}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </label>

            <div className="lobby-floor-field">
              <span>Starting floor</span>
              <div className="lobby-floor-picker" role="radiogroup" aria-label="Starting floor">
                {(Object.keys(floors) as Floor[]).map((f) => {
                  const Icon = floorIcons[f];
                  return (
                    <button
                      key={f}
                      type="button"
                      role="radio"
                      aria-checked={newFloor === f}
                      className={newFloor === f ? 'selected' : ''}
                      onClick={() => setNewFloor(f)}
                    >
                      <Icon size={15} />
                      <span>{floors[f].name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lobby-actions">
              <button type="submit" className="primary-button lobby-enter-btn">
                <Plus size={16} />
                <span>Create & enter</span>
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => handleCreate('copy')}
              >
                <Link2 size={15} />
                <span>{invitedHostFirst ? `Create & invite ${invitedHostFirst}` : 'Create & copy invite'}</span>
              </button>
            </div>
          </form>
        </section>
      </div>

      {otherRooms.length > 0 && (
        <section className="lobby-rooms-section" aria-label="Your rooms and recent rooms">
          <div className="lobby-section-head">
            <h2>Your rooms & recent</h2>
            <span>{otherRooms.length} {otherRooms.length === 1 ? 'room' : 'rooms'}</span>
          </div>
          <div className="lobby-rooms-grid">
            {otherRooms.map((room) => {
              const live = liveStatuses[room.id];
              const title = live?.title || room.title;
              const host = live?.hostName || room.hostName;
              const peers = live?.peers ?? [];
              const count = live?.count ?? 0;
              const Icon = floorIcons[room.floor];
              const resolved = resolvedRoomForEnter(room);
              return (
                <article className="panel lobby-room-tile" key={room.id}>
                  <div className="lobby-tile-top">
                    <span className={`lobby-badge ${room.isMine ? 'mine' : ''}`}>
                      {room.isMine ? 'YOUR ROOM' : host ? `HOST: ${host.toUpperCase()}` : 'RECENT'}
                    </span>
                    <div className="lobby-tile-right">
                      <span className={`lobby-occupancy small ${count > 0 ? 'active' : ''}`}>
                        <i />
                        {count}
                      </span>
                      <button
                        type="button"
                        className={`lobby-bell-btn ${isPushSubscribed(room.id) ? 'on' : ''}`}
                        disabled={pushBusyRoomId === room.id}
                        aria-label={isPushSubscribed(room.id) ? `Mute notifications for ${title}` : `Enable notifications for ${title}`}
                        title={isPushSubscribed(room.id) ? 'Notifications on (click to mute)' : 'Notify me when people join or chat'}
                        onClick={() => onTogglePush(resolved)}
                      >
                        {isPushSubscribed(room.id) ? <BellRing size={14} /> : <Bell size={14} />}
                      </button>
                      <button
                        type="button"
                        className="lobby-remove-btn"
                        aria-label={`Remove ${title} from list`}
                        title="Remove from lobby list"
                        onClick={() => onRemoveRoom(room.id)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                  <h3>{title}</h3>
                  <div className="lobby-tile-meta">
                    <span><Icon size={12} /> {floors[room.floor].name}</span>
                    {peers.length > 0 && (
                      <div className="lobby-mini-avatars" title={peers.map((p) => p.name).join(', ')}>
                        {peers.slice(0, 4).map((p) => (
                          <span key={p.id} style={{ background: p.color }}>{p.emoji}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="lobby-tile-actions">
                    <button type="button" className="primary-button" onClick={() => onEnterRoom(resolved)}>
                      <DoorOpen size={14} /> Enter
                    </button>
                    <button type="button" className="secondary-button" onClick={() => onCopyInvite(resolved)}>
                      <Link2 size={14} /> {room.isMine && invitedHostFirst ? `Invite ${invitedHostFirst}` : 'Copy invite'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
