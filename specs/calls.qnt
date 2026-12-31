// -*- mode: Bluespec; -*-
/**
 * Specification of Olympia's direct 1:1 calling protocol.
 *
 * Models the server-authoritative call signaling state machine in `src/worker.ts`
 * (`OfficeRoom`) and client call state in `src/useRoom.ts` + `src/useMedia.ts`:
 *   - `call_invite`  (including simultaneous glare auto-accept & busy rejection)
 *   - `call_accept`  / `call_decline` / `call_cancel` / `call_hangup`
 *   - `disconnect`   (cleans up ringing/active calls and notifies the other party)
 *   - `reconnectTakeover` (preserves active/ringing calls across silent socket swaps)
 */

module callsProtocol {
  const USERS: Set[str]
  const MAX_CALLS: int

  // ---------------------------------------------------------------------------
  // Types
  // ---------------------------------------------------------------------------

  type CallRecord = {
    id: int,           // Server-minted monotonic call ID
    caller: str,       // User who initiated the call
    callee: str,       // User being called
    status: str        // "ringing" | "active"
  }

  type ClientView = {
    inRoom: bool,      // User currently has a live WebSocket in OfficeRoom
    callId: int,       // 0 if idle, otherwise ID of the call this client sees
    peer: str,         // "" if idle, otherwise other participant's user ID
    status: str        // "idle" | "outgoing" | "incoming" | "active"
  }

  // ---------------------------------------------------------------------------
  // State variables
  // ---------------------------------------------------------------------------

  var nextCallId: int
  var calls: Set[CallRecord]
  var clients: str -> ClientView
  var lastAction: str

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  pure val idleView: ClientView = {
    inRoom: false,
    callId: 0,
    peer: "",
    status: "idle"
  }

  def userInAnyCall(u: str): bool =
    calls.exists(c => c.caller == u or c.callee == u)

  def findUserCall(u: str): Set[CallRecord] =
    calls.filter(c => c.caller == u or c.callee == u)

  // ---------------------------------------------------------------------------
  // Initial state
  // ---------------------------------------------------------------------------

  action init = all {
    nextCallId' = 1,
    calls' = Set(),
    clients' = USERS.mapBy(_ => idleView),
    lastAction' = "init"
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  /// User enters the room (`hello` on a fresh socket).
  action joinRoom(u: str): bool = all {
    not(clients.get(u).inRoom),
    clients' = clients.put(u, { inRoom: true, callId: 0, peer: "", status: "idle" }),
    calls' = calls,
    nextCallId' = nextCallId,
    lastAction' = "joinRoom"
  }

  /// User initiates a direct 1:1 call (`call_invite`).
  /// - If `target` is already ringing `caller` (simultaneous glare), both enter
  ///   the active call immediately instead of failing with busy.
  /// - Otherwise requires both users to be online and idle.
  action callInvite(caller: str, target: str): bool = {
    val glareCalls = calls.filter(c =>
      c.status == "ringing" and c.caller == target and c.callee == caller
    )
    if (glareCalls.size() > 0) {
      nondet g = glareCalls.oneOf()
      val activeRec = { ...g, status: "active" }
      all {
        caller != target,
        clients.get(caller).inRoom,
        clients.get(target).inRoom,
        calls' = calls.exclude(Set(g)).union(Set(activeRec)),
        clients' = clients
          .put(caller, { inRoom: true, callId: g.id, peer: target, status: "active" })
          .put(target, { inRoom: true, callId: g.id, peer: caller, status: "active" }),
        nextCallId' = nextCallId,
        lastAction' = "callInviteGlareAccept"
      }
    } else {
      val cid = nextCallId
      val newRec = { id: cid, caller: caller, callee: target, status: "ringing" }
      all {
        caller != target,
        nextCallId <= MAX_CALLS,
        clients.get(caller).inRoom,
        clients.get(target).inRoom,
        not(userInAnyCall(caller)),
        not(userInAnyCall(target)),
        calls' = calls.union(Set(newRec)),
        clients' = clients
          .put(caller, { inRoom: true, callId: cid, peer: target, status: "outgoing" })
          .put(target, { inRoom: true, callId: cid, peer: caller, status: "incoming" }),
        nextCallId' = nextCallId + 1,
        lastAction' = "callInvite"
      }
    }
  }

  /// Callee accepts a ringing call (`call_accept`).
  action callAccept(c: CallRecord): bool = {
    val activeRec = { ...c, status: "active" }
    all {
      c.status == "ringing",
      clients.get(c.caller).inRoom,
      clients.get(c.callee).inRoom,
      calls' = calls.exclude(Set(c)).union(Set(activeRec)),
      clients' = clients
        .put(c.caller, { inRoom: true, callId: c.id, peer: c.callee, status: "active" })
        .put(c.callee, { inRoom: true, callId: c.id, peer: c.caller, status: "active" }),
      nextCallId' = nextCallId,
      lastAction' = "callAccept"
    }
  }

  /// Callee declines or caller cancels a ringing call (`call_decline` / `call_cancel`).
  action callRejectOrCancel(c: CallRecord): bool = all {
    c.status == "ringing",
    calls' = calls.exclude(Set(c)),
    clients' = clients
      .put(c.caller, { ...clients.get(c.caller), callId: 0, peer: "", status: "idle" })
      .put(c.callee, { ...clients.get(c.callee), callId: 0, peer: "", status: "idle" }),
    nextCallId' = nextCallId,
    lastAction' = "callRejectOrCancel"
  }

  /// Either participant hangs up an active call (`call_hangup`).
  action callHangup(c: CallRecord): bool = all {
    c.status == "active",
    calls' = calls.exclude(Set(c)),
    clients' = clients
      .put(c.caller, { ...clients.get(c.caller), callId: 0, peer: "", status: "idle" })
      .put(c.callee, { ...clients.get(c.callee), callId: 0, peer: "", status: "idle" }),
    nextCallId' = nextCallId,
    lastAction' = "callHangup"
  }

  /// Silent duplicate-session reconnect takeover (`upsertAvatar` with `wasTakeover`):
  /// server preserves any ringing/active call and re-hydrates `client.call` in `snapshot`.
  action reconnectTakeover(u: str): bool = all {
    clients.get(u).inRoom,
    clients' = clients,
    calls' = calls,
    nextCallId' = nextCallId,
    lastAction' = "reconnectTakeover"
  }

  /// User leaves or drops WebSocket (`dropSession` non-silent):
  /// ends any ringing/active call involving `u` and resets the other participant to idle.
  action disconnect(u: str): bool = {
    val affected = findUserCall(u)
    val others = affected.map(c => if (c.caller == u) c.callee else c.caller)
    all {
      clients.get(u).inRoom,
      calls' = calls.exclude(affected),
      clients' = USERS.mapBy(x =>
        if (x == u) idleView
        else if (others.contains(x)) { ...clients.get(x), callId: 0, peer: "", status: "idle" }
        else clients.get(x)
      ),
      nextCallId' = nextCallId,
      lastAction' = "disconnect"
    }
  }

  // ---------------------------------------------------------------------------
  // Next-state relation
  // ---------------------------------------------------------------------------

  action step = {
    nondet u = USERS.oneOf()
    nondet v = USERS.oneOf()
    any {
      joinRoom(u),
      callInvite(u, v),
      all {
        calls.size() > 0,
        nondet c = calls.oneOf()
        any {
          callAccept(c),
          callRejectOrCancel(c),
          callHangup(c)
        }
      },
      reconnectTakeover(u),
      disconnect(u)
    }
  }

  // ---------------------------------------------------------------------------
  // Safety Invariants
  // ---------------------------------------------------------------------------

  /// 1. No user can ever be in a call with themselves.
  val noSelfCall: bool =
    calls.forall(c => c.caller != c.callee)

  /// 2. Each user participates in at most one ringing or active call at a time.
  val atMostOneCallPerUser: bool =
    USERS.forall(u => findUserCall(u).size() <= 1)

  /// 3. Every participant of a live call is currently online in the room.
  val onlyOnlineInCall: bool =
    calls.forall(c => clients.get(c.caller).inRoom and clients.get(c.callee).inRoom)

  /// 4. Client call views stay strictly consistent and symmetric with server state:
  ///    if Alice thinks she's in an active call with Bob, Bob is in the same active call with Alice.
  val symmetricCallViews: bool =
    USERS.forall(u => {
      val cu = clients.get(u)
      if (cu.status == "idle")
        not(userInAnyCall(u)) and cu.callId == 0 and cu.peer == ""
      else
        cu.inRoom and
        calls.exists(c =>
          c.id == cu.callId and
          ((c.caller == u and c.callee == cu.peer and
            ((c.status == "ringing" and cu.status == "outgoing") or
             (c.status == "active" and cu.status == "active"))) or
           (c.callee == u and c.caller == cu.peer and
            ((c.status == "ringing" and cu.status == "incoming") or
             (c.status == "active" and cu.status == "active"))))
        )
    })

  val allCallSafety: bool =
    noSelfCall and
    atMostOneCallPerUser and
    onlyOnlineInCall and
    symmetricCallViews
}

/// Concrete 3-user model (covers caller, callee, AND busy third party / glare).
module calls {
  import callsProtocol(USERS = Set("alice", "bob", "carol"), MAX_CALLS = 2).*
}
