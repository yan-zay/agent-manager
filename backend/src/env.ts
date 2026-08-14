import { config as loadDotEnv } from 'dotenv'
import { resolve } from 'path'

const configuredPath = process.env.AI_FACTORY_ENV_FILE
const defaultPath = resolve(process.cwd(), '..', '.env')

loadDotEnv({ path: configuredPath ? resolve(configuredPath) : defaultPath })
