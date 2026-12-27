// The questions of `sf1` for people who do not give every option
import { statSync } from "node:fs"
import { homedir } from "node:os"
import * as prompts from "@clack/prompts"
import type { Registry } from "./accept.ts"
import { describeSoundFont, readInfo } from "./describe.ts"
import {
  type FontInfo,
  fontInfoSchema,
  type License,
  spdxLicenses,
} from "./font.ts"
import { type LicenseFile, readLicenseFile } from "./license.ts"
import { holderOf } from "./names.ts"
import type { Submitter } from "./review.ts"
import { slugify } from "./slug.ts"

/** The user pressed Ctrl+C or said no */
export class CancelledError extends Error {}

async function ask<T>(answer: Promise<T>): Promise<Exclude<T, symbol>> {
  const value = await answer
  if (prompts.isCancel(value)) {
    throw new CancelledError("Nothing was sent.")
  }
  return value as Exclude<T, symbol>
}

export const confirm = (message: string) => ask(prompts.confirm({ message }))

/** Terminals quote or escape the path of a file that is dropped on them */
export function readTypedPath(text: string): string {
  const path = text.trim()
  const quoted = /^(['"])(.*)\1$/.exec(path)?.[2]
  const plain =
    quoted ??
    (process.platform === "win32" ? path : path.replace(/\\(.)/g, "$1"))
  return plain.replace(/^~(?=[\\/])/, homedir())
}

/** Not prompts.path, which only takes paths below the current directory */
export async function askForFile(
  message = "Which SoundFont? Type its path, or drop the .sf2 file here",
) {
  const isFile = (path: string) =>
    statSync(path, { throwIfNoEntry: false })?.isFile() === true
  const text = await ask(
    prompts.text({
      message,
      validate: (value = "") =>
        isFile(readTypedPath(value)) ? undefined : "There is no such file",
    }),
  )
  return readTypedPath(text)
}

const licenseHints: Partial<Record<License, string>> = {
  "CC0-1.0": "everybody can do everything",
  "CC-BY-4.0": "users have to name the author",
  "CC-BY-SA-4.0": "the same, and changed versions keep this license",
}

/** Asks for what is missing. The SoundFont itself often has the answers. */
export async function askForInfo(
  given: Partial<FontInfo>,
  source: Uint8Array,
  submitter: Submitter,
  { records, transfers }: Registry,
  givenLicenseFile?: LicenseFile,
): Promise<{ info: FontInfo; licenseFile: LicenseFile | undefined }> {
  const askForText = async (
    field: Exclude<keyof FontInfo, "license" | "licenseText">,
    message: string,
    suggestion = "",
    check: (value: string) => string | undefined = () => undefined,
  ) => {
    const validate = (value = "") => {
      const result = fontInfoSchema.shape[field].safeParse(value.trim())
      return result.success
        ? check(value.trim())
        : result.error.issues[0]?.message
    }
    const value = given[field]
    if (value !== undefined) {
      const problem = validate(value)
      if (problem === undefined) {
        return value
      }
      prompts.log.warn(`--${field}: ${problem}`)
    }
    const text = await ask(
      prompts.text({ message, initialValue: suggestion, validate }),
    )
    return text.trim()
  }
  const firstOf = (chunk: string) => readInfo(source, chunk)[0]

  const name = await askForText(
    "name",
    "What is it called?",
    firstOf("INAM")?.slice(0, 100).trim(),
  )
  const id = await askForText(
    "id",
    "Its short name in the registry, for songs and links",
    slugify(name).slice(0, 50).replace(/-$/, ""),
    (value) => {
      const holder = holderOf(value, records, transfers)
      return holder === undefined || holder.ownerId === submitter.id
        ? undefined
        : `${holder.owner} has this name already`
    },
  )
  if (holderOf(id, records, transfers) !== undefined) {
    prompts.log.info(
      `You have "${id}" already. This becomes its latest file, and the old ones stay.`,
    )
  }
  const description = await askForText(
    "description",
    "What is in it? One line about the SoundFont itself",
    describeSoundFont(source, name),
  )
  const author = await askForText(
    "author",
    "Who made it?",
    firstOf("IENG")?.slice(0, 100).trim(),
  )
  // For a custom one, the name is not enough
  const knownLicense = given.license === "custom" ? undefined : given.license
  const answer = givenLicenseFile ?? knownLicense ?? (await askForLicense())
  const licenseFile = typeof answer === "string" ? undefined : answer
  const license =
    typeof answer === "string"
      ? answer
      : knownLicense !== undefined && answer.licenses.includes(knownLicense)
        ? knownLicense
        : await askWhich(answer.licenses)
  const copyright = await askForText(
    "copyright",
    "Its copyright notice",
    firstOf("ICOP")?.slice(0, 200).trim() ??
      `Copyright ${new Date().getFullYear()} ${author}`,
  )
  const edition =
    given.edition ??
    (
      await ask(
        prompts.text({
          message: 'Its version, such as "v3.4 Final" (optional)',
          validate: (value) =>
            value?.trim()
              ? fontInfoSchema.shape.edition.safeParse(value.trim()).error
                  ?.issues[0]?.message
              : undefined,
        }),
      )
    )?.trim()
  return {
    info: {
      id,
      ...(edition ? { edition } : {}),
      name,
      description,
      author,
      license,
      ...(licenseFile === undefined ? {} : { licenseText: licenseFile.text }),
      copyright,
    },
    licenseFile,
  }
}

/** Returns a well-known license, or the file with the text of one */
async function askForLicense(): Promise<License | LicenseFile> {
  const common = Object.keys(licenseHints) as License[]
  const license = await ask(
    prompts.select<License | "unknown">({
      message: "Which license does it have?",
      maxItems: 10,
      options: [
        ...[...new Set([...common, ...spdxLicenses])].map((value) => {
          const hint = licenseHints[value]
          return {
            value,
            label: value,
            ...(hint === undefined ? {} : { hint }),
          }
        }),
        {
          value: "custom",
          label: "Another one",
          hint: "you need a text file with all of it",
        },
        { value: "unknown", label: "I do not know" },
      ],
    }),
  )
  if (license === "unknown") {
    throw new CancelledError(
      "The registry only takes SoundFonts that everybody may change and share. To use yours without the registry, run: pnpm sf1 split <file.sf2> --out <directory>",
    )
  }
  if (license !== "custom") {
    return license
  }
  for (;;) {
    const file = await askForFile(
      "Where is its text? Type the path, or drop a text file here",
    )
    try {
      return await readLicenseFile(file)
    } catch (e) {
      prompts.log.warn((e as Error).message)
    }
  }
}

/** The text of the GPL does not say which one it is */
async function askWhich(licenses: readonly License[]): Promise<License> {
  const [only, ...others] = licenses
  if (only !== undefined && others.length === 0) {
    prompts.log.info(
      only === "custom"
        ? "This is not one of the well-known licenses. The SoundFont is published with the text."
        : `This is ${only}`,
    )
    return only
  }
  return ask(
    prompts.select<License>({
      message: "Which one is it?",
      options: licenses.map((value) => ({ value, label: value })),
    }),
  )
}
