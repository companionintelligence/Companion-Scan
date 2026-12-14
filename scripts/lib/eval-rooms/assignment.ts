/**
 * Optimal assignment for the room evaluation harness: the Hungarian method (Kuhn and Munkres), written from its
 * definition with row and column potentials, O(rows^2 x columns). No dependency.
 *
 * `minCostAssignment` is the general solver for any cost matrix. `bestOneToOne` is what the metrics use: it picks the
 * one-to-one set of pairs that has the most pairs at or above a threshold, and among those the largest total overlap.
 * The first of the two aims is what makes the count of true positives optimal, not just the sum of overlaps (a set of
 * pairs with a higher overlap sum can hold fewer pairs that clear the threshold).
 */

/**
 * For each row of `cost`, the column it is assigned to, with the total cost as small as it can be. Every row of the
 * smaller side is assigned. A matrix with more rows than columns leaves the surplus rows at -1.
 */
export function minCostAssignment(cost: readonly (readonly number[])[]): number[] {
  const rows = cost.length
  const columns = rows === 0 ? 0 : cost[0]!.length
  if (rows === 0 || columns === 0) return new Array<number>(rows).fill(-1)
  if (rows > columns) {
    const transposed: number[][] = Array.from({ length: columns }, (_, c) => Array.from({ length: rows }, (_, r) => cost[r]![c]!))
    const byColumn = minCostAssignment(transposed)
    const byRow = new Array<number>(rows).fill(-1)
    byColumn.forEach((row, column) => {
      if (row >= 0) byRow[row] = column
    })
    return byRow
  }
  // Rows <= columns. Arrays are 1-based; index 0 is the virtual column the augmenting path starts from.
  const rowPotential = new Array<number>(rows + 1).fill(0)
  const columnPotential = new Array<number>(columns + 1).fill(0)
  const rowOfColumn = new Array<number>(columns + 1).fill(0)
  const previousColumn = new Array<number>(columns + 1).fill(0)
  for (let row = 1; row <= rows; row++) {
    rowOfColumn[0] = row
    let column0 = 0
    const slack = new Array<number>(columns + 1).fill(Infinity)
    const used = new Array<boolean>(columns + 1).fill(false)
    do {
      used[column0] = true
      const row0 = rowOfColumn[column0]!
      let delta = Infinity
      let column1 = 0
      for (let column = 1; column <= columns; column++) {
        if (used[column]) continue
        const reduced = cost[row0 - 1]![column - 1]! - rowPotential[row0]! - columnPotential[column]!
        if (reduced < slack[column]!) {
          slack[column] = reduced
          previousColumn[column] = column0
        }
        if (slack[column]! < delta) {
          delta = slack[column]!
          column1 = column
        }
      }
      for (let column = 0; column <= columns; column++) {
        if (used[column]) {
          rowPotential[rowOfColumn[column]!] = rowPotential[rowOfColumn[column]!]! + delta
          columnPotential[column] = columnPotential[column]! - delta
        } else {
          slack[column] = slack[column]! - delta
        }
      }
      column0 = column1
    } while (rowOfColumn[column0] !== 0)
    do {
      const column1 = previousColumn[column0]!
      rowOfColumn[column0] = rowOfColumn[column1]!
      column0 = column1
    } while (column0 !== 0)
  }
  const assignment = new Array<number>(rows).fill(-1)
  for (let column = 1; column <= columns; column++) {
    if (rowOfColumn[column] !== 0) assignment[rowOfColumn[column]! - 1] = column - 1
  }
  return assignment
}

export interface Pairing {
  row: number
  column: number
  overlap: number
}

/**
 * The one-to-one pairs between rows and columns that have the most pairs with `overlap[row][column] >= threshold`, and
 * among the sets with that many pairs the one with the largest overlap sum. A pair below the threshold is never
 * returned. `overlap` holds 0 where two items may not be paired at all (a label that differs).
 */
export function bestOneToOne(overlap: readonly (readonly number[])[], threshold: number): Pairing[] {
  const rows = overlap.length
  const columns = rows === 0 ? 0 : overlap[0]!.length
  if (rows === 0 || columns === 0) return []
  // Each eligible pair is worth more than every possible sum of overlaps (at most min(rows, columns), each at most 1), so
  // the solver takes the most pairs first and the largest overlap sum second.
  const bonus = Math.min(rows, columns) + 1
  const cost = overlap.map((line) => line.map((value) => (value > 0 && value >= threshold ? -(bonus + value) : 0)))
  const pairs: Pairing[] = []
  minCostAssignment(cost).forEach((column, row) => {
    if (column < 0) return
    const value = overlap[row]![column]!
    if (value > 0 && value >= threshold) pairs.push({ row, column, overlap: value })
  })
  return pairs
}
