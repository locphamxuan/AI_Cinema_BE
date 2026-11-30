import { Module } from '@nestjs/common';
import { DeviceModule } from './device/device.module';
import { StreamingSessionModule } from './streaming-session/streaming-session.module';
import { WatchProgressModule } from './watch-progress/watch-progress.module';
import { WatchRoomModule } from './watch-room/watch-room.module';

@Module({
  imports: [StreamingSessionModule, DeviceModule, WatchProgressModule, WatchRoomModule],
  exports: [StreamingSessionModule, WatchProgressModule, WatchRoomModule],
})
export class PlaybackModule {}
