package fr.pixelride.app.data.db

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [PointEntity::class, ControlEntity::class, MessageEntity::class, ReplyEntity::class, RideEntity::class],
    version = 1,
    exportSchema = false,
)
abstract class PixelRideDatabase : RoomDatabase() {
    abstract fun outboxDao(): OutboxDao
    abstract fun messageDao(): MessageDao
    abstract fun rideDao(): RideDao

    companion object {
        fun create(context: Context): PixelRideDatabase =
            Room.databaseBuilder(context.applicationContext, PixelRideDatabase::class.java, "pixelride.db").build()
    }
}
