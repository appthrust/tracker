import { describe, expect, test } from 'bun:test'
import { ergoInputSHA256 } from './ergo'

// Computed outside this code (sha256sum) over the text of cmd/internal/ergorun.Prompt.
describe('Ergo input digest', () => {
  test('matches the server digest, including UTF-8, line breaks and markup as written', async () => {
    expect(await ergoInputSHA256('Synthetic check', 'Check the sample input.')).toBe('b8cfd26c6ac8a7c24f1933fe1d2191ccd241701b10113bc0874e22773899839d')
    expect(await ergoInputSHA256('入力検証 🧪', '1行目\n- "quoted" & <b>raw</b>')).toBe('7f8a4656f7574368a3dfe1c5a01f181a44e69b4a07efee8033437727527ba239')
  })

  test('an empty description is part of the prompt, and whitespace is never trimmed', async () => {
    expect(await ergoInputSHA256('Synthetic check', '')).toBe('8012f3cb61e86c07ef33561c6ad8f28e86de171a3646ed8f804314442b82964f')
    expect(await ergoInputSHA256('Synthetic check', ' ')).not.toBe(await ergoInputSHA256('Synthetic check', ''))
  })
})
