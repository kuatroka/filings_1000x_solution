<!-- OPENSPEC:START -->
# OpenSpec Instructions

These instructions are for AI assistants working in this project.

Always open `@/openspec/AGENTS.md` when the request:
- Mentions planning or proposals (words like proposal, spec, change, plan)
- Introduces new capabilities, breaking changes, architecture shifts, or big performance/security work
- Sounds ambiguous and you need the authoritative spec before coding

Use `@/openspec/AGENTS.md` to learn:
- How to create and apply change proposals
- Spec format and conventions
- Project structure and guidelines

Keep this managed block so 'openspec update' can refresh the instructions.

<!-- OPENSPEC:END -->


- If need to use python, use **uv** with virtual environment to run Python scripts and install libraries like duckdb or other.
- Never use **pandas** or **numpy** for data manipulation. Preference 1 is **duckdb**, if not possible then **polars**. 
- Use duckdb for data analysis on parquet, csv, json, .duckdb files
- for js runtime and package management use **bun**
- for data visualization use **uplot** or **echarts**

## Code style
- We want the simplest change possible. We don't care about migration. Code readability matters most, and we're happy to make bigger changes to achieve it. No need to maintain backward compatibility. 


