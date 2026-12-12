Run 2026-12-12T15:35:42.416Z on Bun 1.4.2; 5 warmup rounds, 25 samples per cell; microseconds, median (min to p90).

### Program call (shipped entry, in the arm's own representation)

| phase | arm | 0 items | 10 items | 100 items | 1000 items |
| --- | --- | ---: | ---: | ---: | ---: |
| program.step.view | structural | 1.53 (1.21 to 1.87) | 8.60 (6.76 to 23.7) | 67.4 (61.0 to 78.1) | 604 (552 to 673) |
| program.step.view | reference | 0.95 (0.86 to 1.08) | 4.59 (3.82 to 5.52) | 37.9 (33.4 to 41.1) | 375 (337 to 424) |
| program.step.host | structural | 1.13 (1.01 to 1.43) | 10.3 (7.76 to 13.5) | 58.0 (49.8 to 63.6) | 501 (480 to 570) |
| program.step.host | reference | 0.86 (0.78 to 0.98) | 4.23 (3.59 to 4.85) | 35.2 (29.1 to 39.7) | 317 (299 to 325) |
| program.step.reject | structural | 1.28 (1.16 to 1.44) | 12.0 (9.10 to 13.7) | 63.0 (57.4 to 68.4) | 522 (486 to 566) |
| program.step.reject | reference | 0.97 (0.81 to 1.11) | 4.46 (4.06 to 5.13) | 36.0 (33.8 to 40.7) | 350 (325 to 384) |
| program.update.only | structural | 0.39 (0.37 to 0.47) | 2.82 (2.53 to 3.50) | 23.7 (22.5 to 30.0) | 222 (196 to 260) |
| program.update.only | reference | 0.30 (0.27 to 0.36) | 1.23 (1.05 to 1.45) | 9.30 (8.26 to 11.8) | 90.9 (81.8 to 99.3) |
| program.view.build | structural | 0.40 (0.36 to 0.47) | 5.16 (4.83 to 5.85) | 53.4 (43.8 to 56.1) | 450 (413 to 485) |
| program.view.build | reference | 0.26 (0.24 to 0.30) | 2.91 (2.52 to 3.17) | 27.3 (26.0 to 29.8) | 279 (259 to 315) |

### Pass-through (no work is the goal; structural converts, reference passes)

| phase | arm | 0 items | 10 items | 100 items | 1000 items |
| --- | --- | ---: | ---: | ---: | ---: |
| program.pass.msg | structural | 0.06 (0.06 to 0.07) | 0.07 (0.06 to 0.07) | 0.07 (0.06 to 0.08) | 0.06 (0.06 to 0.07) |
| program.pass.msg | reference | 0.01 (0.00 to 0.01) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) |
| program.pass.model | structural | 0.07 (0.06 to 0.09) | 1.34 (1.04 to 1.48) | 11.2 (9.71 to 18.6) | 87.2 (82.1 to 96.7) |
| program.pass.model | reference | 0.00 (0.00 to 0.01) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) |
| program.pass.view | structural | 0.62 (0.56 to 0.69) | 6.00 (5.05 to 7.17) | 54.2 (45.4 to 60.4) | 439 (414 to 469) |
| program.pass.view | reference | 0.01 (0.01 to 0.01) | 0.00 (0.00 to 0.01) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) |
| program.echo.model | structural | 0.09 (0.08 to 0.11) | 1.25 (1.19 to 1.37) | 12.3 (10.1 to 14.5) | 96.4 (92.3 to 105) |
| program.echo.model | reference | 0.02 (0.02 to 0.02) | 0.02 (0.02 to 0.02) | 0.02 (0.02 to 0.02) | 0.02 (0.01 to 0.02) |
| program.echo.view | structural | 0.72 (0.65 to 0.83) | 6.28 (6.00 to 6.84) | 57.4 (50.5 to 60.7) | 495 (464 to 515) |
| program.echo.view | reference | 0.02 (0.02 to 0.02) | 0.02 (0.02 to 0.02) | 0.02 (0.02 to 0.02) | 0.02 (0.02 to 0.02) |

### Host traversal of the returned view

| phase | arm | 0 items | 10 items | 100 items | 1000 items |
| --- | --- | ---: | ---: | ---: | ---: |
| traversal.select.leftmost | structural | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.01) | 0.00 (0.00 to 0.00) |
| traversal.select.leftmost | reference | 0.00 (0.00 to 0.01) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) | 0.00 (0.00 to 0.00) |
| traversal.walk.actions | reference | 0.03 (0.03 to 0.03) | 0.18 (0.17 to 0.19) | 1.61 (1.55 to 1.66) | 18.9 (17.7 to 20.6) |
| traversal.helper.actions | structural | 0.03 (0.03 to 0.03) | 0.24 (0.22 to 0.30) | 2.11 (1.88 to 2.33) | 23.8 (19.9 to 28.3) |
| traversal.helper.actions | reference | 0.07 (0.06 to 0.08) | 0.55 (0.51 to 0.57) | 5.14 (4.73 to 5.57) | 44.2 (40.6 to 94.2) |
| traversal.helper.toVirtual | structural | 0.51 (0.44 to 0.88) | 5.20 (4.85 to 5.70) | 45.9 (43.8 to 48.4) | 462 (430 to 514) |
| traversal.helper.toVirtual | reference | 0.14 (0.12 to 0.17) | 1.31 (1.10 to 1.61) | 11.9 (11.0 to 13.7) | 145 (127 to 161) |
| traversal.helper.toVirtualText | reference | 0.52 (0.48 to 0.63) | 6.61 (5.92 to 7.30) | 55.5 (53.3 to 61.1) | 598 (560 to 651) |
| traversal.helper.toHtml | structural | 1.80 (1.68 to 1.98) | 19.6 (18.2 to 21.4) | 167 (155 to 177) | 1600 (1476 to 1798) |
| traversal.helper.toHtml | reference | 1.07 (1.04 to 1.24) | 11.3 (10.3 to 12.1) | 93.2 (84.2 to 99.4) | 950 (876 to 1112) |
| traversal.plain.actions | materialized | 0.03 (0.03 to 0.03) | 0.22 (0.21 to 0.23) | 2.10 (1.83 to 2.31) | 23.1 (20.5 to 25.1) |
| traversal.plain.toVirtual | materialized | 0.40 (0.38 to 0.44) | 5.22 (4.60 to 5.81) | 43.6 (41.1 to 46.1) | 463 (421 to 510) |
| traversal.plain.toHtml | materialized | 1.69 (1.63 to 1.96) | 18.9 (17.8 to 20.3) | 167 (155 to 178) | 1925 (1579 to 2445) |

### Explicit materialization (ABI 3, third arm)

| phase | arm | 0 items | 10 items | 100 items | 1000 items |
| --- | --- | ---: | ---: | ---: | ---: |
| materialize.model.in | materialized | 0.11 (0.09 to 0.15) | 1.70 (1.34 to 2.36) | 13.8 (12.8 to 15.7) | 164 (139 to 204) |
| materialize.msg.in | materialized | 0.08 (0.07 to 0.12) | 0.08 (0.08 to 0.08) | 0.08 (0.07 to 0.08) | 0.08 (0.07 to 0.09) |
| materialize.model.out | materialized | 0.03 (0.03 to 0.08) | 0.40 (0.39 to 0.41) | 3.44 (3.33 to 3.55) | 36.2 (32.3 to 40.7) |
| materialize.view.out | materialized | 0.23 (0.21 to 0.23) | 2.33 (2.08 to 2.74) | 19.9 (18.5 to 20.9) | 218 (187 to 274) |

### Persistence (explicit, off the hot path)

| phase | arm | 0 items | 10 items | 100 items | 1000 items |
| --- | --- | ---: | ---: | ---: | ---: |
| persistence.save | structural | 30.4 (25.7 to 49.1) | 517 (382 to 645) | 5014 (3823 to 6208) | 47384 (41396 to 66352) |
| persistence.save | reference | 31.6 (26.6 to 43.2) | 490 (345 to 624) | 4070 (3434 to 5843) | 46303 (40020 to 69764) |
| persistence.load | structural | 35.9 (32.0 to 44.7) | 686 (594 to 763) | 6256 (4894 to 7803) | 74934 (48611 to 94990) |
| persistence.load | reference | 38.6 (32.3 to 47.0) | 591 (529 to 703) | 4465 (3825 to 7167) | 62800 (51164 to 82319) |

### Frame: one interaction, trace off

| phase | arm | 0 items | 10 items | 100 items | 1000 items |
| --- | --- | ---: | ---: | ---: | ---: |
| frame.view.select | structural | 1.10 (1.02 to 1.29) | 8.14 (6.05 to 8.96) | 59.2 (54.4 to 63.7) | 677 (582 to 779) |
| frame.view.select | reference | 0.80 (0.76 to 0.92) | 3.89 (3.62 to 4.50) | 33.9 (31.6 to 36.4) | 396 (339 to 454) |
| frame.view.render | structural | 2.27 (2.15 to 2.38) | 12.7 (11.9 to 14.7) | 109 (100 to 119) | 1151 (1063 to 1293) |
| frame.view.render | reference | 1.16 (1.07 to 1.27) | 4.92 (4.60 to 5.42) | 46.8 (41.7 to 51.5) | 568 (459 to 637) |
| frame.view.render | materialized | 2.53 (2.33 to 2.84) | 13.6 (13.1 to 14.6) | 116 (108 to 127) | 1204 (1161 to 1272) |
| frame.host.select | structural | 1.08 (1.03 to 1.23) | 6.21 (5.62 to 6.90) | 53.5 (48.5 to 58.3) | 572 (490 to 661) |
| frame.host.select | reference | 0.89 (0.75 to 1.02) | 3.60 (3.33 to 4.06) | 28.7 (27.8 to 32.7) | 325 (305 to 363) |
| frame.host.render | structural | 2.15 (2.00 to 2.65) | 11.9 (11.4 to 12.9) | 107 (96.9 to 113) | 1069 (1001 to 1223) |
| frame.host.render | reference | 1.11 (0.96 to 1.24) | 5.35 (4.68 to 6.03) | 41.1 (37.8 to 44.2) | 460 (415 to 551) |
| frame.host.render | materialized | 2.39 (2.24 to 2.87) | 14.3 (13.1 to 16.0) | 114 (107 to 121) | 1185 (1091 to 1260) |
| frame.reject.select | structural | 1.16 (1.02 to 1.27) | 7.86 (6.50 to 9.02) | 52.2 (49.8 to 57.5) | 535 (493 to 607) |
| frame.reject.select | reference | 0.89 (0.78 to 1.00) | 4.40 (4.03 to 4.83) | 32.4 (31.2 to 36.5) | 350 (334 to 405) |
| frame.reject.render | structural | 1.78 (1.63 to 2.14) | 13.3 (12.0 to 14.4) | 108 (102 to 113) | 1088 (977 to 1202) |
| frame.reject.render | reference | 1.01 (0.92 to 1.15) | 5.77 (5.32 to 7.08) | 44.5 (41.4 to 46.3) | 474 (447 to 530) |
| frame.reject.render | materialized | 1.99 (1.73 to 2.42) | 15.4 (13.5 to 16.9) | 116 (111 to 123) | 1187 (1075 to 1330) |
| frame.loop.reject | structural | 1.23 (1.05 to 1.49) | 7.29 (6.55 to 8.44) | 53.7 (49.9 to 58.1) | 573 (521 to 658) |
| frame.loop.reject | reference | 0.85 (0.78 to 1.01) | 4.31 (3.99 to 4.67) | 34.3 (32.7 to 37.6) | 350 (332 to 425) |

### Pass-through scaling

| entry | arm | smallest (ns) | largest (ns) | extra ns per item |
| --- | --- | ---: | ---: | ---: |
| pass.model | structural | 66.6 | 87171.6 | 87.105 |
| pass.msg | structural | 64.2 | 60.4 | -0.004 |
| pass.view | structural | 619.9 | 438816.8 | 438.197 |
| echo.model | structural | 91.2 | 96416.6 | 96.325 |
| echo.view | structural | 720.9 | 495066.6 | 494.346 |
| pass.model | reference | 5.0 | 4.3 | -0.001 |
| pass.msg | reference | 5.1 | 4.0 | -0.001 |
| pass.view | reference | 5.1 | 3.3 | -0.002 |
| echo.model | reference | 19.9 | 15.0 | -0.005 |
| echo.view | reference | 18.5 | 15.6 | -0.003 |

heap structural (1000 items, 3000 frames): settled heap MB at 0=36.5, 750=37.3, 1500=37.1, 2250=38.0, 3000=38.0; KB held per step: modelsAndViews 545, modelsOnly 82, viewsOnly 479
heap reference (1000 items, 3000 frames): settled heap MB at 0=36.1, 750=36.2, 1500=36.2, 2250=36.2, 3000=36.2; KB held per step: modelsAndViews 818, modelsOnly 95, viewsOnly 739

Relative difference of medians between the two runs, 126 phases of 5 us or more: median 10%, p90 30%, largest 54% (reference/1000/frame.host.render).
