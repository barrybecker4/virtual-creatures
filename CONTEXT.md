# Evolving Virtual Creatures

Domain language for genotype evolution, physics simulation, and interactive breeding of articulated virtual creatures inspired by Karl Sims (1994).

## Language

**Genotype**:
The encoded blueprint for a creature — either a direct body graph or a CPPN that generates morphology.
_Avoid_: genome, DNA, individual (when you mean the encoded plan specifically)

**Body plan**:
The tree of rigid parts, joints, and neural controllers that a genotype describes before simulation.
_Avoid_: skeleton, mesh, rig

**Direct-graph encoding**:
A genotype whose body plan is stored explicitly as a rooted graph of nodes and attachment edges.
_Avoid_: direct graph (noun phrase without hyphen in prose is fine, but prefer this term in docs)

**Phenotype**:
The decoded rigid-body assembly and motor controller ready for physics simulation.
_Avoid_: instance, model, mesh

**DirectGraphEditor**:
The module that owns all structural edits to a direct-graph body plan — add, extend, mirror, graft, remove, and LLM rebuild.
_Avoid_: graph service, topology handler, body builder (for mutation/crossover edits)

**Body kinematics**:
The module that owns attach geometry — parent-local offsets, surface snap, hinge placement, child COM offset, and quaternion transforms shared by decode and simulation.
_Avoid_: transform utils, math helpers, attachment service

**Genotype edit**:
A validated LLM body-plan proposal (`nodes`, `rootId`, `reasoning`) normalized and applied to a direct-graph parent.
_Avoid_: mutation delta, patch, LLM response

**Evolution session**:
One run of the generational loop from seeded population through selection, variation, and evaluation.
_Avoid_: job, batch, experiment (unless referring to the CLI eval harness)

**Task**:
A fitness environment and scoring rules (walk, jump, reach, swim) that define what “good movement” means.
_Avoid_: level, scenario, world (when you mean the scoring contract specifically)

**Elite**:
A high-fitness genotype persisted for gallery seeding or later runs.
_Avoid_: favorite, champion (favorite is UI language; elite is the persisted artifact)
