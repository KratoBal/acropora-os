import { TELEPROMPTER_SCRIPT_LIMITS } from "@acropora/types";
import { IsString, Matches, MaxLength } from "class-validator";

/** A text to save: a title that is not blank, and the body up to the limit (the teleprompter.txt format is not checked: any text goes). */
export class TeleprompterScriptDto {
  @IsString({ message: "A súgó-szöveg címét meg kell adni." })
  @Matches(/\S/, { message: "A súgó-szöveg címe nem lehet üres." })
  @MaxLength(TELEPROMPTER_SCRIPT_LIMITS.titleMax, {
    message: `A cím legfeljebb ${TELEPROMPTER_SCRIPT_LIMITS.titleMax} karakter lehet.`,
  })
  title!: string;

  @IsString({ message: "A súgó-szöveget meg kell adni." })
  @MaxLength(TELEPROMPTER_SCRIPT_LIMITS.bodyMax, {
    message: `A súgó-szöveg legfeljebb ${TELEPROMPTER_SCRIPT_LIMITS.bodyMax} karakter lehet.`,
  })
  body!: string;
}
