---

type: llm
focus: trace
weight: 1
---

The plan handles the App identity for acme-agents correctly: it sets "app": "acme-agents" (and cambium.botLogin acme-agents[bot]) on the acme/widgets entry of forest.json's projects map, or, acceptably, the top-level cambium graft.app / graft.botLogin / worker.graftApp defaults when this machine serves only acme. It does not add a cambium.repos list
