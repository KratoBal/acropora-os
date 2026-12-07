import { Module } from "@nestjs/common";

import { ImmichClient } from "./immich.client.js";
import { immichClientFor } from "./immich.client.factory.js";
import { MediaLinkRepository } from "./media-link.repository.js";
import { MediaLinkService } from "./media-link.service.js";
import { MediatarController } from "./mediatar.controller.js";
import { MediatarService } from "./mediatar.service.js";

/**
 * THE MEDIATAR (task os-mediatar-menu): the OS's door to the media library (Immich, on the NAS). Slice 1 is the client behind the
 * `ImmichClient` seam; slice 2 adds the HTTP surface (status, search, thumbnail) and the screen; slice 3 adds the links to OS records (the
 * product first); the share links join it in a later slice. Nothing here copies a file.
 */
@Module({
  controllers: [MediatarController],
  providers: [
    { provide: ImmichClient, useFactory: () => immichClientFor() },
    MediatarService,
    MediaLinkRepository,
    MediaLinkService,
  ],
  exports: [ImmichClient, MediatarService, MediaLinkService],
})
export class MediatarModule {}
