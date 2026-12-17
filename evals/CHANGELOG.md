# Prompts Changelog

All notable changes to the evaluator prompt files will be documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---
## [1.13.1](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.13.0...evals-prompts-v1.13.1) (2026-12-16)


### Documentation

* Add READMEs for new instructional materials evals ([#510](https://github.com/learning-commons-org/evaluators/issues/510)) ([2a5e0f1](https://github.com/learning-commons-org/evaluators/commit/2a5e0f1f647aff181d1df7ed8c2a371409e1dccd))

## [1.13.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.12.0...evals-prompts-v1.13.0) (2026-12-16)


### Features

* **evals:** add the instructional-materials evaluators ([#485](https://github.com/learning-commons-org/evaluators/issues/485)) ([f9478e5](https://github.com/learning-commons-org/evaluators/commit/f9478e55ff819b302a32235371254d68dba551df))
* **evals:** declare PDF attachments and either-or attached inputs in the contract schema ([#486](https://github.com/learning-commons-org/evaluators/issues/486)) ([cbf0f5c](https://github.com/learning-commons-org/evaluators/commit/cbf0f5c23bbb5962dc164bf8c29f5c066468a780))
* **sdks:** select a system prompt by an input's value ([#497](https://github.com/learning-commons-org/evaluators/issues/497)) ([662e27a](https://github.com/learning-commons-org/evaluators/commit/662e27a56a6dc3d48e9ebe3e1113a077140378ca))


### Bug Fixes

* **evals:** limit the instructional-materials evaluators to grades 6-8 ([#512](https://github.com/learning-commons-org/evaluators/issues/512)) ([6604d57](https://github.com/learning-commons-org/evaluators/commit/6604d5751f8dd815232b2163e833d4a8d18336e4))
* **grade-level-appropriateness:** reword the prompt and the reasoning field so Claude doesn't refuse it ([#489](https://github.com/learning-commons-org/evaluators/issues/489)) ([5112410](https://github.com/learning-commons-org/evaluators/commit/5112410d96be12c562086162d0781f214bdc8fc6)), closes [#455](https://github.com/learning-commons-org/evaluators/issues/455)

## [1.12.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.11.0...evals-prompts-v1.12.0) (2026-12-09)


### Features

* **evals:** Add meaning complexity evaluator to suite ([#474](https://github.com/learning-commons-org/evaluators/issues/474)) ([ea4c6d3](https://github.com/learning-commons-org/evaluators/commit/ea4c6d304f84b562810bcd634ac5756b590d83f5))


### Documentation

* Add Meaning Complexity docs ([#488](https://github.com/learning-commons-org/evaluators/issues/488)) ([54d386f](https://github.com/learning-commons-org/evaluators/commit/54d386fda5c34f1ac75ed244a656e733d4f6320f))
* Enhance input_paths description in Graphics Complexity evaluator's input_schema.json ([#469](https://github.com/learning-commons-org/evaluators/issues/469)) ([0ff28bf](https://github.com/learning-commons-org/evaluators/commit/0ff28bf501b54267f16621264347589f4122099e))

## [1.11.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.10.0...evals-prompts-v1.11.0) (2026-11-25)


### Features

* add a per-step output cap (generation.max_output_tokens) to the contract and both SDKs ([#441](https://github.com/learning-commons-org/evaluators/issues/441)) ([3a5e037](https://github.com/learning-commons-org/evaluators/commit/3a5e037a341ac5f0842be3c61af179778d49aef7))
* add provider-agnostic generation.reasoning_effort to the contract and both SDKs ([#438](https://github.com/learning-commons-org/evaluators/issues/438)) ([99e678a](https://github.com/learning-commons-org/evaluators/commit/99e678abfc7d2eaa690e953da6090aece79645b7))
* **evals:** cap output on the Sentence Structure and Vocabulary Complexity steps ([#444](https://github.com/learning-commons-org/evaluators/issues/444)) ([865fd4e](https://github.com/learning-commons-org/evaluators/commit/865fd4efcff7f19addc0641cd1a08110c86adf9d))
* **evals:** move Vocabulary Complexity to gpt-6-luna and gemini-3.8-flash ahead of the gpt-4o, gpt-4.1 and gemini-2.5-pro retirements ([#421](https://github.com/learning-commons-org/evaluators/issues/421)) ([426eeb4](https://github.com/learning-commons-org/evaluators/commit/426eeb47aae7d1575b91e6ded751a3c0a672443f))
* **sentence-structure:** move grades 3-4 to gpt-6-luna and grades 5-12 to gpt-5.5 at reasoning effort none ([#436](https://github.com/learning-commons-org/evaluators/issues/436)) ([aa496c7](https://github.com/learning-commons-org/evaluators/commit/aa496c79dbf0b50db419974e4a1a18273a9fb309))


### Bug Fixes

* **sentence-structure:** align feature names, flooring, and rubric boundaries ([#404](https://github.com/learning-commons-org/evaluators/issues/404)) ([e1b5dfb](https://github.com/learning-commons-org/evaluators/commit/e1b5dfb4631ffff37819e18d040efca04506bb5d))


### Documentation

* Add models used for all evaluators ([#453](https://github.com/learning-commons-org/evaluators/issues/453)) ([26ea241](https://github.com/learning-commons-org/evaluators/commit/26ea241143b95181841766d2c27611bda42367b9))

## [1.10.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.9.0...evals-prompts-v1.10.0) (2026-11-04)


### Features

* **python-sdk:** accept structured evaluator inputs ([#354](https://github.com/learning-commons-org/evaluators/issues/354)) ([946d5f4](https://github.com/learning-commons-org/evaluators/commit/946d5f4a6d9185ed37a3d92c3f53e99f6b65754a))
* **ts-sdk:** add the Critical Thinking evaluator ([#350](https://github.com/learning-commons-org/evaluators/issues/350)) ([b9b06a6](https://github.com/learning-commons-org/evaluators/commit/b9b06a645dcef4ea50eccc6d602259a1f4b6b112))


### Bug Fixes

* **evals:** take the midpoint of the two middle ratings for Critical Thinking Overall ([#420](https://github.com/learning-commons-org/evaluators/issues/420)) ([8362a00](https://github.com/learning-commons-org/evaluators/commit/8362a00d321f04f86131d707e9b8e462e4772e63))
* **sdks:** judge the standard copy that has learning components ([#377](https://github.com/learning-commons-org/evaluators/issues/377)) ([f8e880f](https://github.com/learning-commons-org/evaluators/commit/f8e880f8b220a265a117f72715370bb386d1f338))
* **sdks:** require the feedback key, nullable as the contract declares it ([#388](https://github.com/learning-commons-org/evaluators/issues/388)) ([78c9ad9](https://github.com/learning-commons-org/evaluators/commit/78c9ad97ca89f577f9c8241fb8d243f93c1ddd55))


### Documentation

* Update datasets/README with latest correct info ([#403](https://github.com/learning-commons-org/evaluators/issues/403)) ([e1315f9](https://github.com/learning-commons-org/evaluators/commit/e1315f9d360db179e3819b99034489831b12d72b))

## [1.9.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.8.0...evals-prompts-v1.9.0) (2026-10-10)


### Features

* **evals:** add Graphics Accuracy evaluator contract under graphics/math ([#321](https://github.com/learning-commons-org/evaluators/issues/321)) ([527c1c5](https://github.com/learning-commons-org/evaluators/commit/527c1c5eb9c140cf30ad0a44e528abf3f74a9983))
* **evals:** add graphics complexity evaluator ([#293](https://github.com/learning-commons-org/evaluators/issues/293)) ([11c87bb](https://github.com/learning-commons-org/evaluators/commit/11c87bb1991c588b7a11cc6c69a0963a5c4eab28))
* **evals:** declare where attached images go relative to the prompt text ([#365](https://github.com/learning-commons-org/evaluators/issues/365)) ([59d2396](https://github.com/learning-commons-org/evaluators/commit/59d2396e7c92f8dcc1a2ebe8445f252c21c4d674))
* **evals:** mark output properties the model produces but SDKs do not return ([#337](https://github.com/learning-commons-org/evaluators/issues/337)) ([06dadde](https://github.com/learning-commons-org/evaluators/commit/06daddeb4cfa5bc9c4f06ddd8616fc8f5a544318))

## [1.8.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.7.0...evals-prompts-v1.8.0) (2026-10-02)


### Features

* **evals:** add Critical Thinking onto the shared evaluator contract ([#188](https://github.com/learning-commons-org/evaluators/issues/188)) ([02d1a3c](https://github.com/learning-commons-org/evaluators/commit/02d1a3ced12d5985cc3ca0b0608e02cc7622244d))
* **evals:** declare non-text attachments on prompt steps in the contract schema ([#331](https://github.com/learning-commons-org/evaluators/issues/331)) ([a8d1018](https://github.com/learning-commons-org/evaluators/commit/a8d10185b68bce17cd68bb741df8bc9d6a732ca9))


### Documentation

* Audit READMEs for v1.0 launch ([#213](https://github.com/learning-commons-org/evaluators/issues/213)) ([7e0a650](https://github.com/learning-commons-org/evaluators/commit/7e0a65008075a479f512d2a8410ed116a76ce19d))
* point text complexity links at the current docs site paths ([#294](https://github.com/learning-commons-org/evaluators/issues/294)) ([991dbc5](https://github.com/learning-commons-org/evaluators/commit/991dbc5a837114c7d973187750539a92bbbe1310))

## [1.7.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.6.0...evals-prompts-v1.7.0) (2026-08-31)


### Features

* **evals:** add Background Knowledge Demands onto the shared evaluator contract ([#173](https://github.com/learning-commons-org/evaluators/issues/173)) ([658631f](https://github.com/learning-commons-org/evaluators/commit/658631fdcaba834f98e9f6960c790efb6ceaf412))
* **evals:** add Meaning Directness onto the shared evaluator contract ([#161](https://github.com/learning-commons-org/evaluators/issues/161)) ([5d0cee2](https://github.com/learning-commons-org/evaluators/commit/5d0cee2e0284839687f92a2a7cbb2fee4911b598))
* **evals:** add Sentence Structure onto the shared evaluator contract ([#174](https://github.com/learning-commons-org/evaluators/issues/174)) ([10f2fcd](https://github.com/learning-commons-org/evaluators/commit/10f2fcd13f66ae2e8d62c260e0ad679263cb1554))
* **evals:** add Vocabulary Complexity onto the shared evaluator contract ([#163](https://github.com/learning-commons-org/evaluators/issues/163)) ([a434a7a](https://github.com/learning-commons-org/evaluators/commit/a434a7ac213a878148632755774a78a7b844871b))


### Bug Fixes

* **evals-prompts:** correct GLA grade bands and re-sync prompt copies ([#159](https://github.com/learning-commons-org/evaluators/issues/159)) ([5e581a2](https://github.com/learning-commons-org/evaluators/commit/5e581a274624ca3a6f4951344501745eb84e02fa))

## [1.6.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.5.0...evals-prompts-v1.6.0) (2026-06-24)


### Features

* add Quill productive-coaching feedback evaluators (early access) ([#114](https://github.com/learning-commons-org/evaluators/pull/114)) ([1294761](https://github.com/learning-commons-org/evaluators/commit/129476104f783450dfcc7e0f1b499fdeeb76ba4d))
* add Intertextuality evaluator (early access) ([#113](https://github.com/learning-commons-org/evaluators/pull/113)) ([6e5a703](https://github.com/learning-commons-org/evaluators/commit/6e5a70335c014fc1e8d804816c2c459dc5407a67))

## [1.5.0](https://github.com/learning-commons-org/evaluators/compare/evals-prompts-v1.4.0...evals-prompts-v1.5.0) (2026-05-07)


### Features

* add Purpose evaluator (early access) ([#51](https://github.com/learning-commons-org/evaluators/issues/51)) ([5fe4f82](https://github.com/learning-commons-org/evaluators/commit/5fe4f82cd3990f6b4c46e66d2ab1f812c5923840))

## [1.4.0] - 2026-03-20

### Added
- `conventionality/system.txt` — system prompt for early access Conventionality evaluator
- `conventionality/user.txt` — user prompt for early access Conventionality evaluator 

## [1.3.0] - 2026-03-18

### Added
- `subject-matter-knowledge/system.txt` — system prompt for the SMK evaluator
- `subject-matter-knowledge/user.txt` — user prompt for the SMK evaluator

## [1.2.0] - 2026-02-19

### Added
- `vocabulary/other-grades-system.txt` — system prompt for Vocabulary evaluator (grades 5–12)
- `vocabulary/other-grades-user.txt` — user prompt for Vocabulary evaluator (grades 5–12)

### Changed
- `vocabulary/grades-3-4-system.txt` — updated to reference "Qualitative Text Complexity rubric (SAP)"

## [1.1.0] - 2026-02-18

### Added
- `sentence-structure/rubric-grades-5-12.txt` — SS complexity scoring rubric for grades 5–12

### Changed
- `sentence-structure/complexity-system.txt` — updated to reference "Qualitative Text Complexity rubric (SAP)"
- `sentence-structure/analysis-user.txt` — added `Basic Complex` and `Advanced Complex` to the sentence type definitions

## [1.0.0] - 2025-09-23

### Added
- `grade-level-appropriateness/system.txt` — system prompt for the GLA evaluator
- `grade-level-appropriateness/user.txt` — user prompt for the GLA evaluator
- `sentence-structure/analysis-system.txt` — system prompt for SS sentence analysis
- `sentence-structure/analysis-user.txt` — user prompt for SS sentence analysis
- `sentence-structure/complexity-system.txt` — system prompt for SS complexity scoring
- `sentence-structure/complexity-user.txt` — user prompt for SS complexity scoring
- `sentence-structure/rubric-grade-3.txt` — SS complexity scoring rubric for grade 3
- `sentence-structure/rubric-grade-4.txt` — SS complexity scoring rubric for grade 4
- `vocabulary/background-knowledge.txt` — background knowledge context for the Vocabulary evaluator
- `vocabulary/grades-3-4-system.txt` — system prompt for Vocabulary evaluator (grades 3–4)
- `vocabulary/grades-3-4-user.txt` — user prompt for Vocabulary evaluator (grades 3–4)
