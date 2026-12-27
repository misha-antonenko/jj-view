/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/** A jj string pattern that matches only `name`. */
export function matchExactly(name: string): string {
    return `exact:${JSON.stringify(name)}`;
}
