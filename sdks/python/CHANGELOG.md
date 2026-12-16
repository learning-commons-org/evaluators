# Changelog

All notable changes to the `learning-commons-evaluators` Python SDK will be documented in this file.

## [1.5.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v1.4.0...sdks-python-v1.5.0) (2026-12-16)


### Features

* **python-sdk:** add the Subject Matter Accuracy and Classroom Readiness evaluators ([#498](https://github.com/learning-commons-org/evaluators/issues/498)) ([88de5e8](https://github.com/learning-commons-org/evaluators/commit/88de5e831e3988b6cfcfb958cde5595ac03452a9))
* **python-sdk:** attach PDFs and accept either-or attached inputs ([#492](https://github.com/learning-commons-org/evaluators/issues/492)) ([16a3dd8](https://github.com/learning-commons-org/evaluators/commit/16a3dd8078cd192bb8dec344c1bc9c94cf061733))
* **sdks:** select a system prompt by an input's value ([#497](https://github.com/learning-commons-org/evaluators/issues/497)) ([662e27a](https://github.com/learning-commons-org/evaluators/commit/662e27a56a6dc3d48e9ebe3e1113a077140378ca))


### Bug Fixes

* **grade-level-appropriateness:** reword the prompt and the reasoning field so Claude doesn't refuse it ([#489](https://github.com/learning-commons-org/evaluators/issues/489)) ([5112410](https://github.com/learning-commons-org/evaluators/commit/5112410d96be12c562086162d0781f214bdc8fc6)), closes [#455](https://github.com/learning-commons-org/evaluators/issues/455)
* **python-sdk:** declare the license as an SPDX expression ([#508](https://github.com/learning-commons-org/evaluators/issues/508)) ([efb21e9](https://github.com/learning-commons-org/evaluators/commit/efb21e97fc0f52f71992b1e5d39b511146d56643))

## [1.4.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v1.3.0...sdks-python-v1.4.0) (2026-12-09)


### Features

* **python-sdk:** add the Meaning Complexity evaluator ([#475](https://github.com/learning-commons-org/evaluators/issues/475)) ([a93fbed](https://github.com/learning-commons-org/evaluators/commit/a93fbed09d0c582394b1d6af3758adaf32b6f156))


### Bug Fixes

* **sdks:** say a retired bundled model may need an SDK upgrade ([#473](https://github.com/learning-commons-org/evaluators/issues/473)) ([9bc0d2f](https://github.com/learning-commons-org/evaluators/commit/9bc0d2f92f1c06cd1f9765cc9a291f1f8f07e041))


### Documentation

* Add Meaning Complexity docs ([#488](https://github.com/learning-commons-org/evaluators/issues/488)) ([54d386f](https://github.com/learning-commons-org/evaluators/commit/54d386fda5c34f1ac75ed244a656e733d4f6320f))
* Enhance input_paths description in Graphics Complexity evaluator's input_schema.json ([#469](https://github.com/learning-commons-org/evaluators/issues/469)) ([0ff28bf](https://github.com/learning-commons-org/evaluators/commit/0ff28bf501b54267f16621264347589f4122099e))

## [1.3.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v1.2.0...sdks-python-v1.3.0) (2026-11-24)


### Features

* add a per-step output cap (generation.max_output_tokens) to the contract and both SDKs ([#441](https://github.com/learning-commons-org/evaluators/issues/441)) ([3a5e037](https://github.com/learning-commons-org/evaluators/commit/3a5e037a341ac5f0842be3c61af179778d49aef7))
* add provider-agnostic generation.reasoning_effort to the contract and both SDKs ([#438](https://github.com/learning-commons-org/evaluators/issues/438)) ([99e678a](https://github.com/learning-commons-org/evaluators/commit/99e678abfc7d2eaa690e953da6090aece79645b7))
* **evals:** cap output on the Sentence Structure and Vocabulary Complexity steps ([#444](https://github.com/learning-commons-org/evaluators/issues/444)) ([865fd4e](https://github.com/learning-commons-org/evaluators/commit/865fd4efcff7f19addc0641cd1a08110c86adf9d))
* **evals:** move Vocabulary Complexity to gpt-6-luna and gemini-3.8-flash ahead of the gpt-4o, gpt-4.1 and gemini-2.5-pro retirements ([#421](https://github.com/learning-commons-org/evaluators/issues/421)) ([426eeb4](https://github.com/learning-commons-org/evaluators/commit/426eeb47aae7d1575b91e6ded751a3c0a672443f))
* **python-sdk:** add llm_provider to inject a caller-supplied LLM provider ([#405](https://github.com/learning-commons-org/evaluators/issues/405)) ([270dd6f](https://github.com/learning-commons-org/evaluators/commit/270dd6f9aaa6fc7cd412dc56173df26b9fa6a803))
* **python-sdk:** add per-provider extras and report a missing vendor SDK ([#410](https://github.com/learning-commons-org/evaluators/issues/410)) ([696378b](https://github.com/learning-commons-org/evaluators/commit/696378b73fb522a96e05bf57635114af2355365a))
* report an injected llm_provider as custom:&lt;label&gt; in telemetry ([#411](https://github.com/learning-commons-org/evaluators/issues/411)) ([cc63a62](https://github.com/learning-commons-org/evaluators/commit/cc63a62abc19b433986a9e13826e1c5fc6ab1fd7))
* **sentence-structure:** move grades 3-4 to gpt-6-luna and grades 5-12 to gpt-5.5 at reasoning effort none ([#436](https://github.com/learning-commons-org/evaluators/issues/436)) ([aa496c7](https://github.com/learning-commons-org/evaluators/commit/aa496c79dbf0b50db419974e4a1a18273a9fb309))


### Bug Fixes

* **python-sdk:** accept older openai and anthropic releases ([#409](https://github.com/learning-commons-org/evaluators/issues/409)) ([03a297b](https://github.com/learning-commons-org/evaluators/commit/03a297bd9dcdc8dd780e5e27ee803b0c1f6e3994))
* report Anthropic refusals as LLMRefusalError in both SDKs ([#442](https://github.com/learning-commons-org/evaluators/issues/442)) ([861e2cd](https://github.com/learning-commons-org/evaluators/commit/861e2cdcbfe00b322d0b2b3b0d24233868d724a7))
* **sentence-structure:** align feature names, flooring, and rubric boundaries ([#404](https://github.com/learning-commons-org/evaluators/issues/404)) ([e1b5dfb](https://github.com/learning-commons-org/evaluators/commit/e1b5dfb4631ffff37819e18d040efca04506bb5d))
* **sentence-structure:** reword the analysis step's reasoning field so Claude doesn't refuse it ([#440](https://github.com/learning-commons-org/evaluators/issues/440)) ([510b0e0](https://github.com/learning-commons-org/evaluators/commit/510b0e06aa52099c4b993c0ba2764b8914288020))

## [1.2.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v1.1.0...sdks-python-v1.2.0) (2026-11-04)


### Features

* **python-sdk:** accept structured evaluator inputs ([#354](https://github.com/learning-commons-org/evaluators/issues/354)) ([946d5f4](https://github.com/learning-commons-org/evaluators/commit/946d5f4a6d9185ed37a3d92c3f53e99f6b65754a))
* **python-sdk:** add the Critical Thinking evaluator ([#351](https://github.com/learning-commons-org/evaluators/issues/351)) ([18536e4](https://github.com/learning-commons-org/evaluators/commit/18536e4432a5e6c3a2f711b6e6ee1d97a35326b8))
* **ts-sdk:** add the Critical Thinking evaluator ([#350](https://github.com/learning-commons-org/evaluators/issues/350)) ([b9b06a6](https://github.com/learning-commons-org/evaluators/commit/b9b06a645dcef4ea50eccc6d602259a1f4b6b112))


### Bug Fixes

* **evals:** take the midpoint of the two middle ratings for Critical Thinking Overall ([#420](https://github.com/learning-commons-org/evaluators/issues/420)) ([8362a00](https://github.com/learning-commons-org/evaluators/commit/8362a00d321f04f86131d707e9b8e462e4772e63))
* **python-sdk:** don't resample a completion cut off at temperature 0 ([#387](https://github.com/learning-commons-org/evaluators/issues/387)) ([0d0233c](https://github.com/learning-commons-org/evaluators/commit/0d0233c5734325d425101014782926a35f7ff675))
* **sdks:** judge the standard copy that has learning components ([#377](https://github.com/learning-commons-org/evaluators/issues/377)) ([f8e880f](https://github.com/learning-commons-org/evaluators/commit/f8e880f8b220a265a117f72715370bb386d1f338))
* **sdks:** require the feedback key, nullable as the contract declares it ([#388](https://github.com/learning-commons-org/evaluators/issues/388)) ([78c9ad9](https://github.com/learning-commons-org/evaluators/commit/78c9ad97ca89f577f9c8241fb8d243f93c1ddd55))


### Documentation

* Python SDK README update ([#394](https://github.com/learning-commons-org/evaluators/issues/394)) ([f03eec9](https://github.com/learning-commons-org/evaluators/commit/f03eec9e244e53810d1da3bc065cf38e0c09db0a))

## [1.1.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v1.0.0...sdks-python-v1.1.0) (2026-10-10)


### Features

* **evals:** declare where attached images go relative to the prompt text ([#365](https://github.com/learning-commons-org/evaluators/issues/365)) ([59d2396](https://github.com/learning-commons-org/evaluators/commit/59d2396e7c92f8dcc1a2ebe8445f252c21c4d674))
* **sdk:** GraphicsAccuracyEvaluator and image attachments in the Python SDK ([#348](https://github.com/learning-commons-org/evaluators/issues/348)) ([54075aa](https://github.com/learning-commons-org/evaluators/commit/54075aae10d89538a558b1d0023a24cfc59a8b97))
* **sdk:** GraphicsComplexityEvaluator in the Python SDK, with images after the text and model-only fields stripped ([#368](https://github.com/learning-commons-org/evaluators/issues/368)) ([c97d886](https://github.com/learning-commons-org/evaluators/commit/c97d886d8305ffe288305d5fb4a3d57adfcb0ea9))


### Bug Fixes

* **sdk:** build and close an LLM client per provider call ([#357](https://github.com/learning-commons-org/evaluators/issues/357)) ([b92961e](https://github.com/learning-commons-org/evaluators/commit/b92961efddb97bcfb72c736b3614c4c510d8c04b))

## [1.0.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v0.2.1...sdks-python-v1.0.0) (2026-09-29)


### ⚠ BREAKING CHANGES

* **sdk:** the Python SDK now requires Python 3.11 or newer. 3.10 reaches end of life in October 2026.
* **sdk:** evaluator ids move from `student_facing_text.*` to `text_complexity.*`. Results, telemetry and `metadata.id` all carry the new value, and lookups by the former id return nothing — `stable_id` is unchanged for callers keying across time.
* **sdk:** `learning_commons_evaluators.evaluators.student_facing_text.*` and `learning_commons_evaluators.schemas.student_facing_text.*` are now `...text_complexity.*`. Evaluator classes keep their names and are still re-exported from the package root, so `from learning_commons_evaluators import PurposeClarityEvaluator` is unaffected; only deep imports and the evaluator ids in results and telemetry change.
* **sdk:** the 0.2.0 public surface (VocabularyEvaluator, ConventionalityEvaluator, GradeLevelAppropriatenessEvaluator, their input and settings classes, EvaluatorConfig with nested provider configs, the create_config* factories, TelemetryConfig, the answer / explanation result shape, and the error hierarchy) is removed. The 1.0 surface replaces it in the following PRs; no aliases or migration shims are provided.

### Features

* **sdk:** complete the Text Complexity family on the single-step base (DSCR-2188) ([#313](https://github.com/learning-commons-org/evaluators/issues/313)) ([c1569d4](https://github.com/learning-commons-org/evaluators/commit/c1569d47e5fb8e772fc0e4b784bfdc4d3e77569a))
* **sdk:** contract loader, spec error taxonomy, and native provider adapters ([#277](https://github.com/learning-commons-org/evaluators/issues/277)) ([03d1a58](https://github.com/learning-commons-org/evaluators/commit/03d1a58775fd8c5d1a42670b84b367c659077e64))
* **sdk:** generate the Knowledge Graph OpenAPI client (DSCR-2185) ([5a1277b](https://github.com/learning-commons-org/evaluators/commit/5a1277b1c562d6ac3a247a042aa40148abe9b7da))
* **sdk:** Math Standards Alignment, by UUID or by standard code (DSCR-2190) ([#312](https://github.com/learning-commons-org/evaluators/issues/312)) ([f679d1c](https://github.com/learning-commons-org/evaluators/commit/f679d1c5025bd726934f3c6ad0b73ba6400a2c54))
* **sdk:** Python SDK Knowledge Graph client (DSCR-2185) ([46a33c3](https://github.com/learning-commons-org/evaluators/commit/46a33c38ed1c853451edac014953e6e65fd3177d))
* **sdk:** Python SDK telemetry emission from the evaluator base ([#291](https://github.com/learning-commons-org/evaluators/issues/291)) ([9409caa](https://github.com/learning-commons-org/evaluators/commit/9409caa204e6cf419e5464075fe4e940ddee11ba))
* **sdk:** single-step evaluators, flat config, envelope, and registry with three pilots ([#278](https://github.com/learning-commons-org/evaluators/issues/278)) ([5f19227](https://github.com/learning-commons-org/evaluators/commit/5f192279110c78e9047c2e81e58b9de65013ed56))
* **sdk:** the Feedback family's six remaining evaluators (DSCR-2189) ([#314](https://github.com/learning-commons-org/evaluators/issues/314)) ([bd4546d](https://github.com/learning-commons-org/evaluators/commit/bd4546d204c5df52be61e1ef63d34101540fde15))
* **sdk:** the multi-step evaluator base ([#286](https://github.com/learning-commons-org/evaluators/issues/286)) ([d0ab310](https://github.com/learning-commons-org/evaluators/commit/d0ab310a737d9a4f70906cbad1b9cad0f098a5fa))
* **sdk:** Vocabulary Complexity and Sentence Structure on the multi-step base ([#284](https://github.com/learning-commons-org/evaluators/issues/284)) ([dc2b04a](https://github.com/learning-commons-org/evaluators/commit/dc2b04ae5af3002a18b24db10b2a89cbe083c20e))


### Documentation

* **sdk:** bring the Python README up to the TypeScript README's coverage ([#320](https://github.com/learning-commons-org/evaluators/issues/320)) ([98d2cba](https://github.com/learning-commons-org/evaluators/commit/98d2cbaa9b6861218c6d436914f8a2a4410c6a76))


### Build System

* **sdk:** declare Python 3.14 support ([509657a](https://github.com/learning-commons-org/evaluators/commit/509657af8673b67cdaf57e69fd4917a08d70bc93))
* **sdk:** generate the Knowledge Graph client from a filtered spec ([#303](https://github.com/learning-commons-org/evaluators/issues/303)) ([111e19f](https://github.com/learning-commons-org/evaluators/commit/111e19feb430b590f39a1c1fbaf0f173450332cd))
* **sdk:** regenerate the math contract for the declared identifier ([e5daa07](https://github.com/learning-commons-org/evaluators/commit/e5daa07549840499d92e3123608f54e2e813e572))
* **sdk:** require Python 3.11 ([bad803e](https://github.com/learning-commons-org/evaluators/commit/bad803ef7ae1f9527a31007071bac3247e50154a))


### Code Refactoring

* **sdk:** remove the 0.2.0 evaluators, settings machinery, and LangChain provider ([#276](https://github.com/learning-commons-org/evaluators/issues/276)) ([415b119](https://github.com/learning-commons-org/evaluators/commit/415b119fcc9f89114df00f253eb006ad0c45a12d))
* **sdk:** rename the Text Complexity family through the Python SDK ([f7f8ab3](https://github.com/learning-commons-org/evaluators/commit/f7f8ab30af870f112770669fdf93754fa5581e3d))

## [0.2.1](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v0.2.0...sdks-python-v0.2.1) (2026-09-18)


### Documentation

* Audit READMEs for v1.0 launch ([#213](https://github.com/learning-commons-org/evaluators/issues/213)) ([7e0a650](https://github.com/learning-commons-org/evaluators/commit/7e0a65008075a479f512d2a8410ed116a76ce19d))

## [0.2.0](https://github.com/learning-commons-org/evaluators/compare/sdks-python-v0.1.0...sdks-python-v0.2.0) (2026-06-11)


### Features

* **python-sdk:** add Grade Level Appropriateness evaluator ([#92](https://github.com/learning-commons-org/evaluators/issues/92)) ([7232104](https://github.com/learning-commons-org/evaluators/commit/7232104b90870ea9fab2ca630535f004db73ebf8))

## 0.1.0 (2026-05-22)

Initial early release of the Python SDK for Learning Commons educational evaluators.

### Features
  - **Vocabulary Evaluator** — grades 3–12 vocabulary difficulty assessment.
  - **Conventionality Evaluator** — evaluates how explicit, literal, and straightforward a text's meaning is versus how abstract, ironic, figurative, or archaic it is, relative to grades 3–12.
  - **Async-first API** — evaluators expose `async evaluate(...)`, with a synchronous `evaluate_sync(...)` wrapper for non-async callers.
  - **Provider abstraction** — model-agnostic via LangChain; OpenAI, Google, and Anthropic supported.
