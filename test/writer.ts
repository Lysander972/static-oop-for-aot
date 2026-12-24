import { Option } from '@bloodyowl/boxed'
import type { Fields } from './sample.js'

export function clear(target: Fields): void {
  target.fixed = Option.None()
}
