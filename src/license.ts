import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { z } from "zod"
import {
  type FontInfo,
  fontInfoSchema,
  type License,
  spdxLicenses,
} from "./font.ts"

const licensesDir = resolve(import.meta.dirname, "..", "licenses")

type LicenseInfo = Pick<FontInfo, "license" | "licenseText">

/** The text that comes with a SoundFont: its own one, or the usual one */
export const licenseTextOf = async ({ license, licenseText }: LicenseInfo) =>
  licenseText ?? (await readFile(join(licensesDir, `${license}.txt`), "utf8"))

/** Reads a license file of a submitter. */
export function parseLicenseText(data: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data)
  } catch {
    throw new Error("The license has to be a text file in UTF-8")
  }
  return text
    .replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, "\n")
    .replace(/[^\P{C}\n\t]/gu, "")
    .trim()
}

/** Only the words, without who has the copyright and what the license is called */
const wordsOf = (text: string) =>
  text
    .replace(/^[ \t]*(copyright\s+)?(\(c\)|©|copyright\s+[\d<[]).*$/gim, "")
    .replace(/^[ \t]*all rights reserved\.?[ \t]*$/gim, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(the )?(mit|bsd (zero|[023]) clause) license (mit )?/, "")

/**
 * The well-known licenses that have this text. There can be two, because "only"
 * and "or later" are not in the text of the GPL.
 */
export async function identifyLicense(text: string): Promise<License[]> {
  const words = wordsOf(text)
  const found: License[] = []
  for (const license of spdxLicenses) {
    if (wordsOf(await licenseTextOf({ license })) === words) {
      found.push(license)
    }
  }
  return found
}

/** A file with the text of a license, and which licenses it can be */
export interface LicenseFile {
  path: string
  text: string
  licenses: License[]
}

export async function readLicenseFile(path: string): Promise<LicenseFile> {
  const text = parseLicenseText(await readFile(path))
  const { error } = fontInfoSchema.shape.licenseText.safeParse(text)
  if (error !== undefined) {
    throw new Error(`The text of the license: ${z.prettifyError(error)}`)
  }
  const known = await identifyLicense(text)
  return { path, text, licenses: known.length === 0 ? ["custom"] : known }
}

/** Throws if the name of the license and its text do not belong together. */
export async function checkLicense({ license, licenseText }: LicenseInfo) {
  if (licenseText === undefined) {
    if (license === "custom") {
      throw new Error("a custom license needs its text: use --license-file")
    }
    return
  }
  const known = await identifyLicense(licenseText)
  if (known.length === 0 ? license !== "custom" : !known.includes(license)) {
    throw new Error(
      known.length === 0
        ? `the text of the license is not the one of ${license}. If it is another license, leave out --license.`
        : `the license is ${known.join(" or ")}, not ${license}`,
    )
  }
}

export const isSameLicense = (a: LicenseInfo, b: LicenseInfo) =>
  a.license === b.license &&
  (a.license !== "custom" ||
    wordsOf(a.licenseText ?? "") === wordsOf(b.licenseText ?? ""))
