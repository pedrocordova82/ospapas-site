import * as inicial from './20261201_130207_inicial.ts'
import * as seguranca from './20261201_130208_seguranca.ts'
import * as privilegios from './20261201_130209_privilegios.ts'

import * as testemunho from './20261201_130210_testemunho.ts'
import { migrationNames } from './manifest.ts'

export const migrations = [
  { name: migrationNames[0], ...inicial },
  { name: migrationNames[1], ...seguranca },
  { name: migrationNames[2], ...privilegios },
  { name: migrationNames[3], ...testemunho },
]
