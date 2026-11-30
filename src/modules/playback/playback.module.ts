import { Module } from '@nestjs/common';
import { DeviceModule } from './device/device.module';
import { StreamingSessionModule } from './streaming-session/streaming-session.module';
import { WatchProgressModule } from './watch-progress/watch-progress.module';
import { WatchRoomModule } from './watch-room/watch-room.module';

/** Main Flow 3 (playback & viewing experience) and Main Flow 4 (devices & concurrent streams). */
@Module({
  imports: [StreamingSessionModule, DeviceModule, WatchProgressModule, WatchRoomModule],
  exports: [StreamingSessionModule, WatchProgressModule, WatchRoomModule],
})
export class PlaybackModule {}
