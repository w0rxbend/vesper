package com.worxbend.vesper.room

import com.worxbend.vesper.Schema
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store

object RoomTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(RoomsSql, _ => ())
      // Columns added after the first release; older databases get them here.
      Schema.addColumnIfMissing(sql, "rooms", "call_id", "TEXT")
      Schema.addColumnIfMissing(sql, "rooms", "created_at", "INTEGER NOT NULL DEFAULT 0")
      sql.update(DirectPairSql, _ => ())
      sql.update(MembershipsSql, _ => ())
      sql.update(invitesTable("invites"), _ => ())
      allowDeclinedInvites(sql)
      sql.update(PendingInviteSql, _ => ())
      sql.update(MemberRoomsSql, _ => ())
      ()
    }

  /**
   * Gives a call left open by an older build (no call_id) the id of its latest
   * call_started row, and drops a call that has none to idle. Runs after the
   * messages table exists.
   */
  def adoptLegacyCalls(store: Store): Unit =
    store.transact { sql =>
      sql.update(AdoptLegacyCallSql, _ => ())
      sql.update(DropOrphanCallSql, _ => ())
      ()
    }

  private val AdoptLegacyCallSql: String =
    "UPDATE rooms SET call_id = (SELECT m.id FROM messages m WHERE m.room_id = rooms.id " +
      "AND m.kind = 'call_started' ORDER BY m.rowid DESC LIMIT 1) " +
      "WHERE call_mode != 'idle' AND call_id IS NULL"

  private val DropOrphanCallSql: String =
    "UPDATE rooms SET call_mode = 'idle' WHERE call_mode != 'idle' AND call_id IS NULL"

  // Serves the "my rooms" list: memberships by account.
  private val MemberRoomsSql: String =
    "CREATE INDEX IF NOT EXISTS memberships_by_account ON memberships(account_id, room_id)"

  private val RoomsSql: String =
    "CREATE TABLE IF NOT EXISTS rooms (" +
      "id TEXT PRIMARY KEY, " +
      "creator_id TEXT NOT NULL REFERENCES accounts(id), " +
      "name TEXT NOT NULL, " +
      "direct INTEGER NOT NULL CHECK (direct IN (0, 1)), " +
      "call_mode TEXT NOT NULL CHECK (call_mode IN ('idle', 'ringing', 'voice', 'video')), " +
      "pair_low TEXT REFERENCES accounts(id), " +
      "pair_high TEXT REFERENCES accounts(id), " +
      "call_id TEXT, " +
      "created_at INTEGER NOT NULL DEFAULT 0, " +
      "CHECK ((direct = 0 AND pair_low IS NULL AND pair_high IS NULL) OR " +
      "(direct = 1 AND pair_low IS NOT NULL AND pair_high IS NOT NULL AND pair_low < pair_high)))"

  private val DirectPairSql: String =
    "CREATE UNIQUE INDEX IF NOT EXISTS rooms_one_direct_pair " +
      "ON rooms(pair_low, pair_high) WHERE direct = 1"

  private val MembershipsSql: String =
    "CREATE TABLE IF NOT EXISTS memberships (" +
      "room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "account_id TEXT NOT NULL REFERENCES accounts(id), " +
      "PRIMARY KEY (room_id, account_id))"

  private def invitesTable(name: String): String =
    "CREATE TABLE IF NOT EXISTS " + name + " (" +
      "id TEXT PRIMARY KEY, " +
      "room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "from_id TEXT NOT NULL REFERENCES accounts(id), " +
      "to_id TEXT NOT NULL REFERENCES accounts(id), " +
      "status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked', 'declined')))"

  /**
   * SQLite cannot change a CHECK constraint in place. A database from before invites
   * could be declined gets its invites table rebuilt with the wider CHECK, rows kept.
   * Nothing references invites, so dropping the old table breaks no foreign key.
   */
  private def allowDeclinedInvites(sql: Sql): Unit =
    if !Schema.tableDefinition(sql, "invites").contains("'declined'") then
      sql.update(invitesTable(RebuiltInvites), _ => ())
      sql.update(CopyInvitesSql, _ => ())
      sql.update("DROP TABLE invites", _ => ())
      sql.update("ALTER TABLE " + RebuiltInvites + " RENAME TO invites", _ => ())
      ()

  private val RebuiltInvites: String = "invites_rebuilt"

  private val CopyInvitesSql: String =
    "INSERT INTO " + RebuiltInvites + "(id, room_id, from_id, to_id, status) " +
      "SELECT id, room_id, from_id, to_id, status FROM invites"

  private val PendingInviteSql: String =
    "CREATE UNIQUE INDEX IF NOT EXISTS invites_one_pending " +
      "ON invites(room_id, to_id) WHERE status = 'pending'"
