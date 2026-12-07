import { Module } from "@nestjs/common";

import { ImmichClient } from "./immich.client.js";
import { immichClientFor } from "./immich.client.factory.js";

/**
 * THE MEDIATAR (task os-mediatar-menu): the OS's door to the media library (Immich, on the NAS). Slice 1 is the client behind the
 * `ImmichClient` seam; the menu, the search screen and the links to OS records join it in the next slices. Nothing here copies a file.
 */
@Module({
  providers: [{ provide: ImmichClient, useFactory: () => immichClientFor() }],
  exports: [ImmichClient],
})
export class MediatarModule {}
