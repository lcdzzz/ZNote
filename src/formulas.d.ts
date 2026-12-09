declare module 'fast-formula-parser' {
  export interface Position { row: number; col: number; sheet?: string }
  export interface Range { from: Position; to: Position; sheet?: string }
  export interface FormulaError { error: string }
  export type Scalar = string | number | boolean | null | FormulaError
  export default class FormulaParser {
    static FormulaError: new (code: string) => FormulaError
    constructor(config: { onCell: (position: Position) => Scalar; onRange: (range: Range) => Scalar[][] })
    parse(input: string, position: Position): Scalar
  }
}
