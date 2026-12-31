import { Option as O } from '@bloodyowl/boxed'

import { CheckedException, throws } from '@lilysandros/checked-exceptions'
export class DomainError extends CheckedException {
  private readonly domain = true
}
class ReadError extends DomainError {
  private readonly read = true
}
class DetailError extends ReadError {
  private readonly detail = true
}

export class Reader {
  load(): void
  load(key: string): void
  @throws(DetailError)
  load(key = ''): void {
    throw new DetailError()
  }

  @throws(ReadError)
  forward(): void {
    this.load()
  }

  @throws(ReadError)
  handled(): void {
    try {
      this.forward()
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

  /** @throws {DetailError} */
  missing(): void {
    this.load()
  }

  wrongOrder(): void {
    try {
      this.load()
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

  @throws(DetailError, DetailError)
  duplicate(): void {
    this.load()
  }

  @throws(DetailError, ReadError)
  covered(): void {
    this.load('input')
  }

  unchecked(): void {
    throw new TypeError()
  }
}

export class Fields {
  id: number | null = 1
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
const lookup: ReadonlyMap<number, string> = new Map([[0, 'A']])
export const first = O.fromUndefined(items[0]).getOr('A')
export const byId = O.fromUndefined(lookup.get(0)).getOr('A')
