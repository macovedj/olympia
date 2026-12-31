// -*- mode: Bluespec; -*-
/**
 * Specification of Olympia's direct 1:1 calling protocol (online + offline room members).
 *
 * Models the server-authoritative call signaling state machine in `src/worker.ts`
 * (`OfficeRoom`) and client call state in `src/useRoom.ts` + `src/useMedia.ts`:
 *   - Persistent room roster (`knownMembers`): anyone who has entered the room before
 *     can be called even while their app is closed (via Web Push).
 *   - `call_invite`  (online or offline known callee, simultaneous glare auto-accept, busy)
 *   - `call_accept`  / `call_decline` / `call_cancel` / `call_hangup`
 *   - `joinRoom`     (when an offline callee opens the app while ringing, `snapshot.call`
 *                     immediately hydrates their incoming call banner)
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
    caller: str,       // User who initiated the call (always online while ringing/active)
    callee: str,       // User being called (may be offline while ringing, must be online when active)
    status: str        // "ringing" | "active"
  }

  type ClientView = {
    inRoom: bool,      // User currently has a live WebSocket in OfficeRoom
    callId: int,       // 0 if idle/offline, otherwise ID of the call this client sees
    peer: str,         // "" if idle/offline, otherwise other participant's user ID
    status: str        // "idle" | "outgoing" | "incoming" | "active"
  }

  // ---------------------------------------------------------------------------
  // State variables
  // ---------------------------------------------------------------------------

  var nextCallId: int
  var knownMembers: Set[str]       // Persisted room roster: everyone who has ever entered the room
  var calls: Set[CallRecord]
  var clients: str -> ClientView
  var lastAction: str

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  pure val offlineView: ClientView = {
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
    knownMembers' = Set(),
    calls' = Set(),
    clients' = USERS.mapBy(_ => offlineView),
    lastAction' = "init"
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  /// User enters the room (`hello` on a fresh socket).
  /// Adds `u` to the persisted `knownMembers` roster. If someone is currently
  /// ringing `u` while they were offline, `snapshot.call` hydrates `incoming`.
  action joinRoom(u: str): bool = {
    val incomingCalls = calls.filter(c => c.status == "ringing" and c.callee == u)
    if (incomingCalls.size() > 0) {
      nondet inc = incomingCalls.oneOf()
      all {
        not(clients.get(u).inRoom),
        knownMembers' = knownMembers.union(Set(u)),
        clients' = clients.put(u, { inRoom: true, callId: inc.id, peer: inc.caller, status: "incoming" }),
        calls' = calls,
        nextCallId' = nextCallId,
        lastAction' = "joinRoomWhileRinging"
      }
    } else {
      all {
        not(clients.get(u).inRoom),
        knownMembers' = knownMembers.union(Set(u)),
        clients' = clients.put(u, { inRoom: true, callId: 0, peer: "", status: "idle" }),
        calls' = calls,
        nextCallId' = nextCallId,
        lastAction' = "joinRoom"
      }
    }
  }

  /// User initiates a direct 1:1 call (`call_invite`) to any known room member
  /// (whether currently online OR offline with the app closed).
  /// - If `target` is already ringing `caller` (simultaneous glare), both enter
  ///   the active call immediately.
  /// - Otherwise requires caller online, target in `knownMembers`, and neither busy.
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
        knownMembers' = knownMembers,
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
      val targetOnline = clients.get(target).inRoom
      val nextTargetView =
        if (targetOnline) { inRoom: true, callId: cid, peer: caller, status: "incoming" }
        else offlineView
      all {
        caller != target,
        nextCallId <= MAX_CALLS,
        clients.get(caller).inRoom,
        knownMembers.contains(target),
        not(userInAnyCall(caller)),
        not(userInAnyCall(target)),
        knownMembers' = knownMembers,
        calls' = calls.union(Set(newRec)),
        clients' = clients
          .put(caller, { inRoom: true, callId: cid, peer: target, status: "outgoing" })
          .put(target, nextTargetView),
        nextCallId' = nextCallId + 1,
        lastAction' = if (targetOnline) "callInvite" else "callInviteOffline"
      }
    }
  }

  /// Callee accepts a ringing call (`call_accept`, requires callee online).
  action callAccept(c: CallRecord): bool = {
    val activeRec = { ...c, status: "active" }
    all {
      c.status == "ringing",
      clients.get(c.caller).inRoom,
      clients.get(c.callee).inRoom,
      knownMembers' = knownMembers,
      calls' = calls.exclude(Set(c)).union(Set(activeRec)),
      clients' = clients
        .put(c.caller, { inRoom: true, callId: c.id, peer: c.callee, status: "active" })
        .put(c.callee, { inRoom: true, callId: c.id, peer: c.caller, status: "active" }),
      nextCallId' = nextCallId,
      lastAction' = "callAccept"
    }
  }

  /// Callee declines or caller cancels a ringing call (`call_decline` / `call_cancel`).
  action callRejectOrCancel(c: CallRecord): bool = {
    val calleeOnline = clients.get(c.callee).inRoom
    all {
      c.status == "ringing",
      knownMembers' = knownMembers,
      calls' = calls.exclude(Set(c)),
      clients' = clients
        .put(c.caller, { ...clients.get(c.caller), callId: 0, peer: "", status: "idle" })
        .put(c.callee, if (calleeOnline) { inRoom: true, callId: 0, peer: "", status: "idle" } else offlineView),
      nextCallId' = nextCallId,
      lastAction' = "callRejectOrCancel"
    }
  }

  /// Either participant hangs up an active call (`call_hangup`).
  action callHangup(c: CallRecord): bool = all {
    c.status == "active",
    knownMembers' = knownMembers,
    calls' = calls.exclude(Set(c)),
    clients' = clients
      .put(c.caller, { ...clients.get(c.caller), callId: 0, peer: "", status: "idle" })
      .put(c.callee, { ...clients.get(c.callee), callId: 0, peer: "", status: "idle" }),
    nextCallId' = nextCallId,
    lastAction' = "callHangup"
  }

  /// Silent duplicate-session reconnect takeover (`upsertAvatar` with `wasTakeover`):
  /// preserves any ringing/active call and re-hydrates `client.call` in `snapshot`.
  action reconnectTakeover(u: str): bool = all {
    clients.get(u).inRoom,
    knownMembers' = knownMembers,
    clients' = clients,
    calls' = calls,
    nextCallId' = nextCallId,
    lastAction' = "reconnectTakeover"
  }

  /// User leaves or drops WebSocket (`dropSession` non-silent):
  /// ends any ringing/active call involving `u` and resets any online peer to idle,
  /// while keeping `u` in `knownMembers` so others can still call them later.
  action disconnect(u: str): bool = {
    val affected = findUserCall(u)
    val others = affected.map(c => if (c.caller == u) c.callee else c.caller)
    all {
      clients.get(u).inRoom,
      knownMembers' = knownMembers,
      calls' = calls.exclude(affected),
      clients' = USERS.mapBy(x =>
        if (x == u) offlineView
        else if (others.contains(x) and clients.get(x).inRoom)
          { ...clients.get(x), callId: 0, peer: "", status: "idle" }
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

  /// 3. Active calls always have BOTH participants online; ringing calls always have
  ///    an online caller and a known room member as callee (who may still be offline).
  val callParticipantLiveness: bool =
    calls.forall(c =>
      clients.get(c.caller).inRoom and
      knownMembers.contains(c.callee) and
      (c.status == "active" implies clients.get(c.callee).inRoom)
    )

  /// 4. Every online client's call view strictly matches server state (and offline
  ///    clients always sit in offlineView until they open the room and get snapshot.call).
  val symmetricCallViews: bool =
    USERS.forall(u => {
      val cu = clients.get(u)
      if (not(cu.inRoom))
        cu == offlineView
      else if (cu.status == "idle")
        not(userInAnyCall(u)) and cu.callId == 0 and cu.peer == ""
      else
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
    callParticipantLiveness and
    symmetricCallViews
}

/// Concrete 3-user model (online + offline room members, glare, busy, reconnect).
module calls {
  import callsProtocol(USERS = Set("alice", "bob", "carol"), MAX_CALLS = 2).*
}
