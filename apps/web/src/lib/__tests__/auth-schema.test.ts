import { describe, it, expect } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { mcp } from '@better-auth/mcp';
import { jwt, twoFactor } from 'better-auth/plugins';
import { schema } from '@amate/db';
describe('Better Auth OAuth schema compatibility',()=>{
  it('contains every field required by the installed provider',()=>{
    const plugin=mcp({resource:'http://localhost:3000/mcp',loginPage:'/sign-in',consentPage:'/consent'});
    for (const [name,model] of Object.entries({...plugin.schema!,...jwt().schema,...twoFactor().schema})) {
      const table=schema[name as keyof typeof schema];
      expect(table, name).toBeDefined();
      const columns=getTableColumns(table);
      for(const field of Object.keys(model.fields)) expect(columns,`${name}.${field}`).toHaveProperty(field);
    }
  });
});
