# Shared-symbol callsite sweep lens

A component prop, function signature, exported type, or render-prop shape changed. A callsite that ignores the changed field still type-checks, so the compiler is no evidence here.

1. Enumerate every usage of each changed symbol with line-level search (`rg -n`, never `rg -l` or `grep -l`).
2. Open and verify each usage by hand against the new shape.
3. In the coverage note, give the count of usages found and checked per symbol.
