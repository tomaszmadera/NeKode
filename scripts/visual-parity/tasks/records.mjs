// Resume source of the visual parity capture: prints .nekode/records.json of the project.
import { readFileSync } from 'node:fs'

process.stdout.write(readFileSync('.nekode/records.json', 'utf8'))
