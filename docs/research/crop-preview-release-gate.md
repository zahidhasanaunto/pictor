# Crop preview release gate

Status: blocked; do not publish the pending Skia/UI 0.3.0 release yet.

Release review reproduced a non-timeout assertion failure in
`packages/skia/test/cropPreview.test.ts`, under `release gate: overlapping commits`.
The other 30 tests in that file pass.

## Reproduction

1. The scene holds crop A.
2. Gesture one dispatches crop B; its scene update is delayed.
3. Gesture two finishes with crop C before either commit reaches the scene.
   Its claim is generation 2, settling, from A.
4. The older commit B reaches the scene.
5. `resolve` returns `settled`, retiring generation 2, although C has not arrived.

The current API cannot distinguish an older commit from the matching commit:
it checks only whether the committed crop differs from `from`. A generation on
the preview alone does not identify the generation of the incoming document.
This can expose B while the preview was already showing C.

The existing overlapping-gesture tests keep gesture two **active** when B
arrives; they do not cover gesture two already being **settling**.

## Additional missing coverage

The identical-coordinate template test changes PHOTO to OTHER. It therefore
tests source replacement, not a template change preserving source and crop.
An explicit layout/session invalidation contract and test are still needed.

Fix the reconciliation contract and its regression before packing for public
release. Do not change the failing assertion to accept early retirement. No
package was published as part of this review.
