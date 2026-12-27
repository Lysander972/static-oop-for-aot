import { Option } from '@bloodyowl/boxed'
import { Reader, type Fields } from './sample.js'

export class Caller {
  call(): void {
    new Reader().load('document')
  }
}

export function clear(target: Fields): void {
  target.fixed = Option.None()
}
