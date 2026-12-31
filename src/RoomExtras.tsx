import { Calendar, Check, Clock, Download, ExternalLink, Link2, MapPin, Music, Plus, RefreshCw, Trash2, Unlink, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { buildInviteUrl, floors, type CalendarEvent, type Floor, type NowPlaying, type RoomInfo } from './model';

function OverlayModal({
  title,
  subtitle,
  icon,
  close,
  children,
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal-card extras-modal" role="dialog" aria-modal="true" aria-label={title}>
        <button type="button" className="modal-close" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
        <div className="modal-head">
          <div className="modal-icon">{icon}</div>
          <div>
            <h2>{title}</h2>
            <p>{subtitle}</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

function toIcsUtc(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function buildGoogleCalendarUrl(ev: CalendarEvent, roomUrl: string): string {
  const loc = [floors[ev.floor]?.name, ev.location].filter(Boolean).join(' · ');
  const details = [ev.description, `Join in Olympia Academy: ${roomUrl}`].filter(Boolean).join('\n\n');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: ev.title,
    dates: `${toIcsUtc(ev.startTime)}/${toIcsUtc(ev.endTime)}`,
    details,
    location: loc ? `${loc} (${roomUrl})` : roomUrl,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function downloadIcs(ev: CalendarEvent, roomUrl: string): void {
  const escIcs = (s: string) =>
    s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const loc = [floors[ev.floor]?.name, ev.location].filter(Boolean).join(' - ');
  const desc = [ev.description, `Join in Olympia Academy: ${roomUrl}`].filter(Boolean).join('\n\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Olympia Academy//Room Calendar//EN',
    'BEGIN:VEVENT',
    `UID:${ev.id}@olympia-academy`,
    `DTSTAMP:${toIcsUtc(Date.now())}`,
    `DTSTART:${toIcsUtc(ev.startTime)}`,
    `DTEND:${toIcsUtc(ev.endTime)}`,
    `SUMMARY:${escIcs(ev.title)}`,
    `DESCRIPTION:${escIcs(desc)}`,
    `LOCATION:${escIcs(loc || roomUrl)}`,
    `URL:${roomUrl}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = `${ev.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'olympia-event'}.ics`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 2000);
}

function formatEventTime(startMs: number, endMs: number): string {
  const start = new Date(startMs);
  const end = new Date(endMs);
  const now = new Date();
  const isToday = start.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow = start.toDateString() === tomorrow.toDateString();
  const dayLabel = isToday
    ? 'Today'
    : isTomorrow
      ? 'Tomorrow'
      : start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const timeFmt: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  return `${dayLabel}, ${start.toLocaleTimeString(undefined, timeFmt)} – ${end.toLocaleTimeString(undefined, timeFmt)}`;
}

function defaultStartInputs(): { date: string; time: string } {
  const next = new Date(Date.now() + 30 * 60_000);
  next.setMinutes(next.getMinutes() < 30 ? 30 : 0, 0, 0);
  if (next.getMinutes() === 0) next.setHours(next.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`,
    time: `${pad(next.getHours())}:${pad(next.getMinutes())}`,
  };
}

export function CalendarModal({
  room,
  events,
  localId,
  currentFloor,
  onCreate,
  onRsvp,
  onDelete,
  onGoToFloor,
  close,
}: {
  room: RoomInfo;
  events: CalendarEvent[];
  localId: string;
  currentFloor: Floor;
  onCreate: (input: {
    title: string;
    description?: string;
    startTime: number;
    endTime: number;
    floor: Floor;
    location?: string;
  }) => void;
  onRsvp: (eventId: string, status: 'yes' | 'maybe' | 'none') => void;
  onDelete: (eventId: string) => void;
  onGoToFloor?: (floor: Floor) => void;
  close: () => void;
}) {
  const defaults = useMemo(() => defaultStartInputs(), []);
  const [showForm, setShowForm] = useState(events.length === 0);
  const [showPast, setShowPast] = useState(false);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(defaults.date);
  const [time, setTime] = useState(defaults.time);
  const [durationMin, setDurationMin] = useState(60);
  const [floor, setFloor] = useState<Floor>(currentFloor);
  const [location, setLocation] = useState('Meeting Room');
  const [description, setDescription] = useState('');

  const now = Date.now();
  const upcoming = useMemo(
    () => events.filter((e) => e.endTime >= now).sort((a, b) => a.startTime - b.startTime),
    [events, now]
  );
  const past = useMemo(
    () => events.filter((e) => e.endTime < now).sort((a, b) => b.startTime - a.startTime),
    [events, now]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || !date || !time) return;
    const startMs = new Date(`${date}T${time}`).getTime();
    if (!Number.isFinite(startMs)) return;
    onCreate({
      title: cleanTitle,
      description: description.trim() || undefined,
      startTime: startMs,
      endTime: startMs + durationMin * 60_000,
      floor,
      location: location.trim() || undefined,
    });
    setTitle('');
    setDescription('');
    setShowForm(false);
  };

  const renderCard = (ev: CalendarEvent) => {
    const isLive = ev.startTime <= now && ev.endTime >= now;
    const myRsvp = ev.rsvps?.[localId]?.status;
    const attendees = Object.entries(ev.rsvps || {});
    const roomUrl = buildInviteUrl(
      { id: room.id, title: room.title, hostName: room.hostName, floor: ev.floor },
      window.location.origin
    );
    const gcalUrl = buildGoogleCalendarUrl(ev, roomUrl);

    return (
      <div className={`cal-event-card${isLive ? ' live' : ''}`} key={ev.id}>
        <div className="cal-event-top">
          <div className="cal-event-title-wrap">
            {isLive && <span className="cal-live-pill">Live now</span>}
            <strong>{ev.title}</strong>
          </div>
          {ev.createdById === localId && (
            <button
              type="button"
              className="cal-icon-btn danger"
              title="Delete event"
              aria-label={`Delete ${ev.title}`}
              onClick={() => onDelete(ev.id)}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
        <div className="cal-event-meta">
          <span><Clock size={12} /> {formatEventTime(ev.startTime, ev.endTime)}</span>
          <span>
            <MapPin size={12} /> {floors[ev.floor]?.name}
            {ev.location ? ` · ${ev.location}` : ''}
          </span>
        </div>
        {ev.description && <p className="cal-event-desc">{ev.description}</p>}
        <div className="cal-event-attendees">
          {attendees.length > 0 ? (
            attendees.map(([uid, info]) => (
              <span className={`cal-rsvp-chip ${info.status}`} key={uid}>
                {info.emoji} {info.name} {info.status === 'maybe' ? '(maybe)' : ''}
              </span>
            ))
          ) : (
            <span className="cal-rsvp-empty">No RSVPs yet</span>
          )}
        </div>
        <div className="cal-event-actions">
          <button
            type="button"
            className={`cal-btn${myRsvp === 'yes' ? ' active' : ''}`}
            onClick={() => onRsvp(ev.id, myRsvp === 'yes' ? 'none' : 'yes')}
          >
            <Check size={13} /> Going
          </button>
          <button
            type="button"
            className={`cal-btn${myRsvp === 'maybe' ? ' active-maybe' : ''}`}
            onClick={() => onRsvp(ev.id, myRsvp === 'maybe' ? 'none' : 'maybe')}
          >
            Maybe
          </button>
          {onGoToFloor && ev.floor !== currentFloor && (
            <button
              type="button"
              className="cal-btn"
              onClick={() => {
                onGoToFloor(ev.floor);
                close();
              }}
            >
              Go to {floors[ev.floor]?.name}
            </button>
          )}
          <a
            className="cal-btn"
            href={gcalUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Add to Google Calendar"
          >
            <ExternalLink size={12} /> Google Cal
          </a>
          <button
            type="button"
            className="cal-btn"
            title="Download .ics calendar invite"
            onClick={() => downloadIcs(ev, roomUrl)}
          >
            <Download size={12} /> .ics
          </button>
        </div>
      </div>
    );
  };

  return (
    <OverlayModal
      title="Room Calendar"
      subtitle={`Shared schedule for ${room.title}. Everyone in this room sees updates live.`}
      icon={<Calendar size={22} />}
      close={close}
    >
      <div className="cal-toolbar">
        <span className="cal-count">{upcoming.length} upcoming</span>
        <button type="button" className="secondary-button" onClick={() => setShowForm((v) => !v)}>
          <Plus size={14} /> {showForm ? 'Hide form' : 'Schedule event'}
        </button>
      </div>

      {showForm && (
        <form className="cal-form" onSubmit={handleSubmit}>
          <label>
            Event title
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Weekly Design Sync or Reading Group"
              maxLength={100}
              required
              autoFocus
            />
          </label>
          <div className="cal-form-row">
            <label>
              Date
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </label>
            <label>
              Start
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
            </label>
            <label>
              Duration
              <select value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))}>
                <option value={15}>15 min</option>
                <option value={30}>30 min</option>
                <option value={45}>45 min</option>
                <option value={60}>1 hour</option>
                <option value={90}>1.5 hours</option>
                <option value={120}>2 hours</option>
              </select>
            </label>
          </div>
          <div className="cal-form-row two">
            <label>
              Floor
              <select value={floor} onChange={(e) => setFloor(e.target.value as Floor)}>
                <option value="office">Main Office</option>
                <option value="rooftop">Rooftop Patio</option>
                <option value="hall">Town Hall</option>
              </select>
            </label>
            <label>
              Zone / Spot
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Meeting Room, Lounge, Pod 1…"
                maxLength={80}
              />
            </label>
          </div>
          <label>
            Notes (optional)
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Agenda, topic, or link"
              maxLength={400}
            />
          </label>
          <button type="submit" className="primary-button" disabled={!title.trim()}>
            <Calendar size={15} /> Create room event
          </button>
        </form>
      )}

      <div className="cal-list">
        {upcoming.length === 0 ? (
          <div className="push-empty">No upcoming events scheduled yet. Click “Schedule event” to add one.</div>
        ) : (
          upcoming.map(renderCard)
        )}
      </div>

      {past.length > 0 && (
        <div className="cal-past-wrap">
          <button type="button" className="cal-past-toggle" onClick={() => setShowPast((v) => !v)}>
            {showPast ? 'Hide' : 'Show'} {past.length} past event{past.length === 1 ? '' : 's'}
          </button>
          {showPast && <div className="cal-list">{past.slice(0, 10).map(renderCard)}</div>}
        </div>
      )}
    </OverlayModal>
  );
}

export function SpotifyModal({
  nowPlaying,
  connected,
  hasClientId,
  serverConfigured,
  customClientId,
  onSetCustomClientId,
  lastfmUser,
  lastfmConfigured,
  lastfmServerEnabled,
  customLastfmKey,
  onSetCustomLastfmKey,
  onConnectLastfm,
  onDisconnectLastfm,
  busy,
  error,
  onConnectSpotify,
  onDisconnectSpotify,
  onRefresh,
  onPasteLink,
  onSetManual,
  onClear,
  close,
}: {
  nowPlaying: NowPlaying | null;
  connected: boolean;
  hasClientId: boolean;
  serverConfigured: boolean;
  customClientId: string;
  onSetCustomClientId: (val: string) => void;
  lastfmUser: string;
  lastfmConfigured: boolean;
  lastfmServerEnabled: boolean;
  customLastfmKey: string;
  onSetCustomLastfmKey: (val: string) => void;
  onConnectLastfm: (username: string, overrideKey?: string) => Promise<boolean>;
  onDisconnectLastfm: () => void;
  busy: boolean;
  error: string | null;
  onConnectSpotify: (overrideClientId?: string) => void;
  onDisconnectSpotify: () => void;
  onRefresh: () => void;
  onPasteLink: (url: string) => Promise<boolean>;
  onSetManual: (title: string, artist: string, url?: string) => void;
  onClear: () => void;
  close: () => void;
}) {
  const [lastfmInput, setLastfmInput] = useState(lastfmUser);
  const [showLastfmSetup, setShowLastfmSetup] = useState(!lastfmConfigured);
  const [linkInput, setLinkInput] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualArtist, setManualArtist] = useState('');
  const [showClientSetup, setShowClientSetup] = useState(!hasClientId);

  const handleLastfmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConnectLastfm(lastfmInput, lastfmServerEnabled ? undefined : customLastfmKey);
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onPasteLink(linkInput);
    if (ok) setLinkInput('');
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    onSetManual(manualTitle, manualArtist);
    setManualTitle('');
    setManualArtist('');
  };

  return (
    <OverlayModal
      title="Listening Status · Spotify & Last.fm"
      subtitle="Let teammates in the room see what track you’re listening to right now."
      icon={<Music size={22} />}
      close={close}
    >
      {nowPlaying && (
        <div className="spotify-current-card">
          {nowPlaying.albumArt ? (
            <img src={nowPlaying.albumArt} alt="" className="spotify-art" />
          ) : (
            <span className="spotify-art fallback"><Music size={18} /></span>
          )}
          <div className="spotify-current-info">
            <span className="spotify-live-label">
              {nowPlaying.source === 'spotify'
                ? 'Live from Spotify'
                : nowPlaying.source === 'lastfm'
                  ? 'Live via Last.fm'
                  : 'Sharing now'}
            </span>
            <strong>{nowPlaying.title}</strong>
            {nowPlaying.artist && <small>{nowPlaying.artist}</small>}
          </div>
          <div className="spotify-current-actions">
            {nowPlaying.url && (
              <a
                className="cal-icon-btn"
                href={nowPlaying.url}
                target="_blank"
                rel="noopener noreferrer"
                title="Open track"
              >
                <ExternalLink size={14} />
              </a>
            )}
            <button type="button" className="cal-icon-btn" title="Stop sharing" onClick={onClear}>
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {error && <div className="push-banner warn"><p>{error}</p></div>}

      <div className="spotify-section">
        <div className="spotify-section-head">
          <strong>Live Auto-Sync via Last.fm</strong>
          {lastfmUser ? (
            <span className="push-status-chip ok">@{lastfmUser}</span>
          ) : (
            <span className="push-status-chip ok">Unlimited users</span>
          )}
        </div>
        {lastfmUser ? (
          <div className="spotify-oauth-row">
            <button type="button" className="secondary-button" onClick={onRefresh} disabled={busy}>
              <RefreshCw size={14} /> Sync now
            </button>
            <button type="button" className="secondary-button" onClick={onDisconnectLastfm}>
              <Unlink size={14} /> Disconnect @{lastfmUser}
            </button>
          </div>
        ) : (
          <>
            <p className="spotify-hint">
              Link your Spotify once in{' '}
              <a
                href="https://www.last.fm/settings/applications"
                target="_blank"
                rel="noopener noreferrer"
                className="cal-past-toggle"
              >
                Last.fm Settings → Applications
              </a>
              , then enter your Last.fm username below. Works for unlimited users (Spotify, Apple Music, YouTube Music).
            </p>
            <form className="spotify-inline-form" onSubmit={(e) => void handleLastfmSubmit(e)}>
              <input
                value={lastfmInput}
                onChange={(e) => setLastfmInput(e.target.value)}
                placeholder="Your Last.fm username"
                disabled={busy}
              />
              <button
                type="submit"
                className="primary-button spotify-connect-btn"
                disabled={!lastfmInput.trim() || !lastfmConfigured || busy}
              >
                Connect
              </button>
            </form>
            {!lastfmServerEnabled && (
              <div className="spotify-setup-box">
                <button
                  type="button"
                  className="cal-past-toggle"
                  onClick={() => setShowLastfmSetup((v) => !v)}
                >
                  {showLastfmSetup ? 'Hide' : 'Configure'} Last.fm API Key
                </button>
                {showLastfmSetup && (
                  <div className="spotify-setup-body">
                    <p>
                      Get a free instant API key at{' '}
                      <a
                        href="https://www.last.fm/api/account/create"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cal-past-toggle"
                      >
                        last.fm/api/account/create
                      </a>
                      , then run <code>npx wrangler secret put LASTFM_API_KEY</code> (or paste it here to test):
                    </p>
                    <input
                      value={customLastfmKey}
                      onChange={(e) => onSetCustomLastfmKey(e.target.value)}
                      placeholder="Paste Last.fm API key (optional local test)"
                    />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="spotify-section">
        <div className="spotify-section-head">
          <strong>Direct Spotify Login (OAuth PKCE)</strong>
          {connected ? (
            <span className="push-status-chip ok">Connected</span>
          ) : (
            <span className="push-status-chip">{hasClientId ? 'Ready' : 'Needs Client ID'}</span>
          )}
        </div>
        {connected ? (
          <div className="spotify-oauth-row">
            <button type="button" className="secondary-button" onClick={onRefresh} disabled={busy}>
              <RefreshCw size={14} /> Sync now
            </button>
            <button type="button" className="secondary-button" onClick={onDisconnectSpotify}>
              <Unlink size={14} /> Disconnect Spotify
            </button>
          </div>
        ) : (
          <>
            <p className="spotify-hint">
              Automatically updates your avatar every 15s with your currently playing Spotify track.
            </p>
            {hasClientId && (
              <button
                type="button"
                className="primary-button spotify-connect-btn"
                onClick={() => onConnectSpotify()}
                disabled={busy}
              >
                <Music size={15} /> Connect Spotify
              </button>
            )}
            {!serverConfigured && (
              <div className="spotify-setup-box">
                <button
                  type="button"
                  className="cal-past-toggle"
                  onClick={() => setShowClientSetup((v) => !v)}
                >
                  {showClientSetup ? 'Hide' : 'Configure'} Spotify Client ID
                </button>
                {showClientSetup && (
                  <div className="spotify-setup-body">
                    <p>
                      Create a free app at <code>developer.spotify.com/dashboard</code>, add redirect URI{' '}
                      <code>{window.location.origin}/</code>, then set <code>SPOTIFY_CLIENT_ID</code> on Cloudflare
                      or paste it here:
                    </p>
                    <div className="spotify-inline-form">
                      <input
                        value={customClientId}
                        onChange={(e) => onSetCustomClientId(e.target.value)}
                        placeholder="Paste Spotify Client ID"
                      />
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!customClientId.trim() || busy}
                        onClick={() => onConnectSpotify(customClientId)}
                      >
                        Connect
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="spotify-section">
        <div className="spotify-section-head">
          <strong>Paste a Spotify Track Link</strong>
          <span className="push-status-chip ok">Works instantly</span>
        </div>
        <form className="spotify-inline-form" onSubmit={(e) => void handleLinkSubmit(e)}>
          <input
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            placeholder="https://open.spotify.com/track/…"
            disabled={busy}
          />
          <button type="submit" className="secondary-button" disabled={!linkInput.trim() || busy}>
            <Link2 size={14} /> Share
          </button>
        </form>
      </div>

      <div className="spotify-section">
        <div className="spotify-section-head">
          <strong>Or type what you’re playing</strong>
        </div>
        <form className="spotify-manual-form" onSubmit={handleManualSubmit}>
          <input
            value={manualTitle}
            onChange={(e) => setManualTitle(e.target.value)}
            placeholder="Song title"
            maxLength={120}
          />
          <input
            value={manualArtist}
            onChange={(e) => setManualArtist(e.target.value)}
            placeholder="Artist (optional)"
            maxLength={120}
          />
          <button type="submit" className="secondary-button" disabled={!manualTitle.trim()}>
            Set
          </button>
        </form>
      </div>
    </OverlayModal>
  );
}
