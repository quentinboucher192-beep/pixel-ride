package fr.pixelride.app.data.db

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Dao
interface OutboxDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertPoint(point: PointEntity): Long

    @Query("SELECT * FROM outbox_points WHERE sessionId = :sessionId ORDER BY t ASC LIMIT :limit")
    suspend fun points(sessionId: String, limit: Int): List<PointEntity>

    @Query("SELECT * FROM outbox_points WHERE sessionId = :sessionId AND t <= :upToT ORDER BY t ASC LIMIT :limit")
    suspend fun pointsUpTo(sessionId: String, upToT: Long, limit: Int): List<PointEntity>

    @Query("DELETE FROM outbox_points WHERE sessionId = :sessionId AND t <= :t")
    suspend fun deletePointsUpTo(sessionId: String, t: Long)

    @Query("SELECT COUNT(*) FROM outbox_points WHERE sessionId = :sessionId")
    suspend fun countPoints(sessionId: String): Int

    @Query("SELECT MAX(t) FROM outbox_points WHERE sessionId = :sessionId")
    suspend fun lastPointTime(sessionId: String): Long?

    @Query("DELETE FROM outbox_points WHERE sessionId = :sessionId")
    suspend fun clearPoints(sessionId: String)

    @Insert
    suspend fun insertControl(control: ControlEntity): Long

    @Query("SELECT * FROM outbox_controls WHERE sessionId = :sessionId ORDER BY t ASC, id ASC")
    suspend fun controls(sessionId: String): List<ControlEntity>

    @Query("DELETE FROM outbox_controls WHERE id = :id")
    suspend fun deleteControl(id: Long)

    @Query("SELECT COUNT(*) FROM outbox_controls WHERE sessionId = :sessionId")
    suspend fun countControls(sessionId: String): Int

    @Query("DELETE FROM outbox_controls WHERE sessionId = :sessionId")
    suspend fun clearControls(sessionId: String)
}

@Dao
interface MessageDao {
    /** Renvoie -1 si le message existait déjà. */
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insert(message: MessageEntity): Long

    @Query("UPDATE messages SET ackedAt = :at WHERE id = :id")
    suspend fun markAcked(id: String, at: Long)

    @Query("SELECT * FROM messages WHERE sessionId = :sessionId ORDER BY createdAt DESC, receivedAt DESC")
    fun observeForSession(sessionId: String): Flow<List<MessageEntity>>

    @Query("SELECT * FROM messages WHERE id = :id")
    suspend fun byId(id: String): MessageEntity?

    @Query("DELETE FROM messages WHERE sessionId = :sessionId")
    suspend fun deleteForSession(sessionId: String)

    @Query("DELETE FROM messages WHERE id = :id")
    suspend fun deleteById(id: String)

    @Insert
    suspend fun insertReply(reply: ReplyEntity): Long

    @Query("SELECT * FROM pending_replies ORDER BY id ASC LIMIT 1")
    suspend fun firstReply(): ReplyEntity?

    @Query("DELETE FROM pending_replies WHERE id = :id")
    suspend fun deleteReply(id: Long)

    @Query("SELECT * FROM pending_replies WHERE sessionId = :sessionId ORDER BY id ASC")
    fun observeReplies(sessionId: String): Flow<List<ReplyEntity>>
}

@Dao
interface RideDao {
    @Upsert
    suspend fun upsert(ride: RideEntity)

    @Query("SELECT * FROM rides WHERE sessionId = :sessionId")
    suspend fun byId(sessionId: String): RideEntity?

    @Query("SELECT * FROM rides ORDER BY startedAt DESC")
    fun observeAll(): Flow<List<RideEntity>>

    @Query("UPDATE rides SET pointsRecorded = pointsRecorded + :count WHERE sessionId = :sessionId")
    suspend fun addPoints(sessionId: String, count: Int)

    @Query("DELETE FROM rides WHERE sessionId = :sessionId")
    suspend fun delete(sessionId: String)
}
