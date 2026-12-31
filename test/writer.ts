import { Option } from 'static-oop-for-aot'
import { Reader, type Fields } from './sample.js'

export class Caller {
  call(): void {
    new Reader().load('document')
  }
}

export function clear(target: Fields): void {
  target.id = null
  target.fixed = Option.None()
}
