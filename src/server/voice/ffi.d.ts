// The two exports of language.swift. This server otherwise uses Node's declarations.
declare module 'bun:ffi' {
  export function dlopen(
    file: string,
    signatures: { igor_language: { args: ['ptr']; returns: 'i32' }; igor_spanish_number: { args: ['f64', 'ptr', 'i32']; returns: 'i32' } },
  ): {
    symbols: { igor_language(input: Buffer): number; igor_spanish_number(n: number, out: Buffer, capacity: number): number }
  }
}
