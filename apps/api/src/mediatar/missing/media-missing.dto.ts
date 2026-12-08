import { IsString, Matches } from "class-validator";

/** The cleanup's one field: the hash of the dry list a person read (`planHash`, 64 lower-case hex). */
export class MediaMissingCleanupDto {
  @IsString()
  @Matches(/^[0-9a-f]{64}$/, { message: "planHash is the dry list's hash" })
  planHash!: string;
}
