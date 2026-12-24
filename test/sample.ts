import { Option as O } from '@bloodyowl/boxed'

export class DomainError extends Error {
  private readonly domain = true
}
class ReadError extends DomainError {
  private readonly read = true
}
class DetailError extends ReadError {
  private readonly detail = true
}

/** @throws {DetailError} */
function load(): void {
  throw new DetailError()
}

/** @throws {ReadError} */
function forward(): void {
  load()
}

function handled(): void {
  try {
    forward()
  } catch (e: unknown) {
    if (e instanceof DetailError) {
      return
    } else if (e instanceof ReadError) {
      return
    } else {
      throw e
    }
  }
}

function missing(): void {
  load()
}
function wrongOrder(): void {
  try {
    load()
  } catch (e: unknown) {
    if (e instanceof ReadError) {
      return
    } else if (e instanceof DetailError) {
      return
    } else {
      throw e
    }
  }
}
/** @throws {Error} */
function wrongRoot(): void {}

export class Fields {
  fixed: O<number> = O.Some(1)
  constant: O<number> = O.fromUndefined(1)
  changing: O<number> = O.Some(2)
  input: O<number> = O.fromUndefined(new Map<string, number>().get('key'))
  clear(): void {
    this.changing = O.None()
  }
}
interface Row {
  name: O<string>
}
const row: Row = { name: O.Some('Ada') }
const items: readonly string[] = ['A']
const lookup: Record<number, string> = { 0: 'A' }
export const first = items[0]
export const byId = lookup[0]
