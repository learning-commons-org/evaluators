# PDF attachment conformance

The executable form of [SDK spec §4.3](../../SPEC.md#43-attached-pdfs): files an SDK must accept or refuse, and exactly how.

- `cases.json` lists each file under `files/`, why it is there, and the outcome: the page count it must be accepted with, or the message it must be refused with. Every case is loaded with the manifest's `bounds` as the input named by `field`.
- `files/` holds the PDFs, none much over 256 KiB (one is just over, to test `max_bytes`).
- `generate.py` writes `files/`; the three encrypted files only when missing, since pypdf salts each one. Run it after changing a case:

  ```shell
  sdks/python/.venv/bin/python -I sdks/conformance/pdf/generate.py
  ```

The bounds are deliberately small (256 KiB, 3 pages) and belong to these tests only. An evaluator declares its real bounds in its own `input_schema.json`, and its `fixtures.json` needs only the PDFs it should accept.

Each SDK's unit suite runs every case:

| SDK | Harness |
| --- | --- |
| TypeScript | `sdks/typescript/tests/unit/features/pdf-conformance.test.ts` |
| Python | `sdks/python/tests/unit/features/test_pdf_conformance.py` |
