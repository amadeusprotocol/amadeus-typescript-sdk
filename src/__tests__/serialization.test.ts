import { describe, it, expect } from 'vitest'
import { encode, decode, decodeContractState } from '../serialization'
import type { SerializableValue, DecodedValue } from '../types'

describe('Serialization (VecPack)', () => {
	describe('Basic Types', () => {
		it('encodes and decodes null', () => {
			const encoded = encode(null)
			const decoded = decode(encoded)

			expect(decoded).toBe(null)
		})

		it('encodes and decodes booleans', () => {
			const trueDecoded = decode(encode(true))
			const falseDecoded = decode(encode(false))

			expect(trueDecoded).toBe(true)
			expect(falseDecoded).toBe(false)
		})

		it('encodes and decodes numbers', () => {
			expect(decode(encode(0))).toBe(0n)
			expect(decode(encode(42))).toBe(42n)
			expect(decode(encode(-42))).toBe(-42n)
			expect(decode(encode(Number.MAX_SAFE_INTEGER))).toBe(BigInt(Number.MAX_SAFE_INTEGER))
		})

		it('encodes and decodes bigints', () => {
			expect(decode(encode(0n))).toBe(0n)
			expect(decode(encode(1234567890123n))).toBe(1234567890123n)
			expect(decode(encode(-1234567890123n))).toBe(-1234567890123n)
		})

		it('encodes and decodes strings', () => {
			const helloEncoded = encode('hello')
			const emptyEncoded = encode('')
			const helloDecoded = decode(helloEncoded)
			const emptyDecoded = decode(emptyEncoded)

			expect(helloDecoded).toEqual(new TextEncoder().encode('hello'))
			expect(emptyDecoded).toEqual(new Uint8Array([]))
		})

		it('encodes and decodes Uint8Array', () => {
			const bytes = new Uint8Array([1, 2, 3, 255])
			const encoded = encode(bytes)
			const decoded = decode(encoded)

			expect(decoded).toEqual(bytes)
		})
	})

	describe('Arrays', () => {
		it('encodes and decodes arrays', () => {
			const arr: SerializableValue[] = [1, 2, 3, 'hello', true, null]
			const encoded = encode(arr)
			const decoded = decode(encoded)

			expect(Array.isArray(decoded)).toBe(true)
			expect(decoded).not.toBeNull()
			if (Array.isArray(decoded)) {
				expect(decoded.length).toBe(6)
			}
		})

		it('encodes and decodes nested arrays', () => {
			const arr: SerializableValue[] = [
				[1, 2],
				[3, 4]
			]
			const encoded = encode(arr)
			const decoded = decode(encoded)

			expect(Array.isArray(decoded)).toBe(true)
			expect(decoded).not.toBeNull()
			if (Array.isArray(decoded) && decoded.length > 0) {
				expect(Array.isArray(decoded[0])).toBe(true)
			}
		})

		it('encodes and decodes empty arrays', () => {
			const arr: SerializableValue[] = []
			const encoded = encode(arr)
			const decoded = decode(encoded)

			expect(Array.isArray(decoded)).toBe(true)
			expect(decoded).not.toBeNull()
			if (Array.isArray(decoded)) {
				expect(decoded.length).toBe(0)
			}
		})
	})

	describe('Objects/Maps', () => {
		it('encodes and decodes objects', () => {
			const obj = { foo: 'bar', count: 42, active: true }
			const encoded = encode(obj)
			const decoded = decode(encoded)

			expect(decoded).toBeInstanceOf(Map)
			const map = decoded as Map<unknown, unknown>
			expect(map.size).toBeGreaterThan(0)
		})

		it('maintains canonical ordering', () => {
			const obj1 = { a: 1, b: 2, c: 3 }
			const obj2 = { c: 3, b: 2, a: 1 }
			const encoded1 = encode(obj1)
			const encoded2 = encode(obj2)

			expect(encoded1).toEqual(encoded2)
		})

		it('encodes and decodes Maps', () => {
			const map = new Map<string, SerializableValue>([
				['key1', 'value1'],
				['key2', 42]
			])
			const encoded = encode(map)
			const decoded = decode(encoded)

			expect(decoded).toBeInstanceOf(Map)
			const decodedMap = decoded as Map<DecodedValue, DecodedValue>
			expect(decodedMap.size).toBeGreaterThan(0)
		})

		it('encodes and decodes nested objects', () => {
			const obj = {
				outer: {
					inner: {
						value: 42
					}
				}
			}
			const encoded = encode(obj)
			const decoded = decode(encoded)

			expect(decoded).toBeInstanceOf(Map)
		})
	})

	describe('Complex Structures', () => {
		it('encodes and decodes complex nested structures', () => {
			const complex: SerializableValue = {
				name: 'test',
				numbers: [1, 2, 3],
				nested: {
					foo: 'bar',
					items: [true, false, null]
				},
				bytes: new Uint8Array([1, 2, 3])
			}
			const encoded = encode(complex)
			const decoded = decode(encoded)

			expect(decoded).toBeInstanceOf(Map)
		})

		it('handles round-trip encoding', () => {
			const original: SerializableValue = {
				tx: {
					signer: new Uint8Array(48),
					nonce: 1234567890n,
					action: {
						op: 'call',
						contract: 'Coin',
						function: 'transfer',
						args: ['recipient', '1000', 'AMA']
					}
				}
			}
			const encoded = encode(original)
			const decoded = decode(encoded)

			expect(decoded).toBeInstanceOf(Map)
		})
	})

	describe('Large Integers (varint)', () => {
		it('encodes and decodes bigints larger than MAX_SAFE_INTEGER', () => {
			// Transaction nonces use Date.now() * 1_000_000n which exceeds MAX_SAFE_INTEGER
			const nonce = BigInt(Date.now()) * 1_000_000n
			expect(nonce).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER))

			const encoded = encode(nonce)
			const decoded = decode(encoded)
			expect(decoded).toBe(nonce)
		})

		it('round-trips a full transaction structure with large nonce', () => {
			const nonce = BigInt(Date.now()) * 1_000_000n
			const tx: SerializableValue = {
				signer: new Uint8Array(48),
				nonce,
				action: {
					op: 'call',
					contract: 'Coin',
					function: 'transfer',
					args: ['recipient', '1000000000', 'AMA']
				}
			}

			const packed: SerializableValue = {
				tx,
				hash: new Uint8Array(32),
				signature: new Uint8Array(96)
			}

			const encoded = encode(packed)
			const decoded = decode(encoded) as Map<DecodedValue, DecodedValue>

			expect(decoded).toBeInstanceOf(Map)

			// Extract nonce from decoded structure
			const txKey = new TextEncoder().encode('tx')
			let txMap: Map<DecodedValue, DecodedValue> | undefined
			for (const [k, v] of decoded.entries()) {
				if (
					k instanceof Uint8Array &&
					k.length === txKey.length &&
					k.every((b, i) => b === txKey[i])
				) {
					txMap = v as Map<DecodedValue, DecodedValue>
					break
				}
			}
			expect(txMap).toBeDefined()

			const nonceKey = new TextEncoder().encode('nonce')
			let decodedNonce: bigint | undefined
			for (const [k, v] of txMap!.entries()) {
				if (
					k instanceof Uint8Array &&
					k.length === nonceKey.length &&
					k.every((b, i) => b === nonceKey[i])
				) {
					decodedNonce = v as bigint
					break
				}
			}
			expect(decodedNonce).toBe(nonce)
		})

		it('encodes and decodes negative large bigints', () => {
			const large = -(BigInt(Number.MAX_SAFE_INTEGER) + 1000n)
			const encoded = encode(large)
			const decoded = decode(encoded)
			expect(decoded).toBe(large)
		})
	})

	describe('canonical varint decoding', () => {
		// VecPack is canonical and the node (vecpak.rs) rejects alternate
		// encodings of the same integer; decode() must agree.
		it('rejects a leading-zero magnitude', () => {
			expect(() => decode(new Uint8Array([0x03, 0x02, 0x00, 0x01]))).toThrow(
				'varint_leading_zero'
			)
		})

		it('rejects zero and negative zero written with a magnitude byte', () => {
			expect(() => decode(new Uint8Array([0x03, 0x01, 0x00]))).toThrow('varint_leading_zero')
			expect(() => decode(new Uint8Array([0x03, 0x81, 0x00]))).toThrow('varint_leading_zero')
			expect(() => decode(new Uint8Array([0x03, 0x80]))).toThrow('noncanonical_zero')
		})

		it('rejects magnitudes longer than 16 bytes', () => {
			const bytes = new Uint8Array([0x03, 0x11, 0x01, ...new Array(16).fill(0)])
			expect(() => decode(bytes)).toThrow('varint')
		})

		it('rejects magnitudes outside the i128 range', () => {
			// 2^127 positive and -(2^127 + 1) both fit in 16 bytes but exceed i128.
			const tooLargePositive = new Uint8Array([0x03, 0x10, 0x80, ...new Array(15).fill(0)])
			const tooLargeNegative = new Uint8Array([
				0x03,
				0x90,
				0x80,
				...new Array(14).fill(0),
				0x01
			])
			expect(() => decode(tooLargePositive)).toThrow('varint_too_large')
			expect(() => decode(tooLargeNegative)).toThrow('varint_too_large')
			expect(() => encode(1n << 127n)).toThrow('varint_too_large')
			expect(() => encode(-((1n << 127n) + 1n))).toThrow('varint_too_large')
		})

		it('round-trips the i128 boundaries', () => {
			const max = (1n << 127n) - 1n
			const min = -(1n << 127n)
			expect(decode(encode(max))).toBe(max)
			expect(decode(encode(min))).toBe(min)
		})

		it('rejects non-canonical length prefixes', () => {
			// List of one null, with the length 1 written as [0x02, 0x00, 0x01].
			expect(() => decode(new Uint8Array([0x06, 0x02, 0x00, 0x01, 0x00]))).toThrow(
				'varint_leading_zero'
			)
		})

		it('rejects truncated varints with a decode error', () => {
			expect(() => decode(new Uint8Array([0x03, 0x02, 0x01]))).toThrow('varint')
			expect(() => decode(new Uint8Array([0x03]))).toThrow('eof')
		})
	})

	describe('decodeContractState', () => {
		it('decodes a map of binary key-value pairs', () => {
			const map = new Map<SerializableValue, SerializableValue>([
				[new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])],
				[new Uint8Array([7, 8]), new Uint8Array([9, 10, 11, 12])]
			])
			const encoded = encode(map)
			const pairs = decodeContractState(encoded)

			expect(pairs).toHaveLength(2)
			for (const [key, value] of pairs) {
				expect(key).toBeInstanceOf(Uint8Array)
				expect(value).toBeInstanceOf(Uint8Array)
			}
		})

		it('accepts ArrayBuffer input', () => {
			const map = new Map<SerializableValue, SerializableValue>([
				[new Uint8Array([1]), new Uint8Array([2])]
			])
			const encoded = encode(map)
			const arrayBuffer = encoded.buffer.slice(
				encoded.byteOffset,
				encoded.byteOffset + encoded.byteLength
			)

			const pairs = decodeContractState(arrayBuffer)
			expect(pairs).toHaveLength(1)
			expect(pairs[0][0]).toEqual(new Uint8Array([1]))
			expect(pairs[0][1]).toEqual(new Uint8Array([2]))
		})

		it('returns empty array for empty map', () => {
			const emptyMap = new Map<SerializableValue, SerializableValue>()
			const encoded = encode(emptyMap)
			const pairs = decodeContractState(encoded)

			expect(pairs).toHaveLength(0)
		})

		it('throws for non-map data', () => {
			const encoded = encode([1, 2, 3])
			expect(() => decodeContractState(encoded)).toThrow('Expected MAP type')
		})

		it('throws for non-binary map values', () => {
			// Integer values decode to bigint, not Uint8Array
			const map = new Map<SerializableValue, SerializableValue>([[new Uint8Array([1]), 42]])
			const encoded = encode(map)
			expect(() => decodeContractState(encoded)).toThrow('Expected Uint8Array')
		})
	})

	describe('Error Cases', () => {
		it('throws on unsupported types', () => {
			expect(() => encode(undefined as unknown as SerializableValue)).toThrow()
		})

		it('does not throw on valid encoding', () => {
			expect(() => encode(0)).not.toThrow()
		})
	})
})
