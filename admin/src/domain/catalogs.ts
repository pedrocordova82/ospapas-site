import { APIError, type CollectionConfig } from 'payload'
import { canUsePanel, deny, geral } from '../access/policies.ts'

export function catalog(activity: boolean): CollectionConfig {
  return {
    slug: activity ? 'categoriasAtividades' : 'tiposFilantropia',
    dbName: activity ? 'categorias_atividades' : 'tipos_filantropia',
    labels: activity ? { singular: 'Categoria de atividade', plural: 'Categorias de atividades' }
      : { singular: 'Tipo de filantropia', plural: 'Tipos de filantropia' },
    admin: { useAsTitle: 'nome' },
    access: { create: geral, read: activity ? canUsePanel : geral, update: geral, delete: () => false },
    defaultSort: ['ordem', 'id'],
    hooks: { beforeChange: [({ data, req, originalDoc }) => {
      if (!geral({ req })) deny()
      if (('codigo' in data && (typeof data.codigo !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(data.codigo))) ||
        ('ordem' in data && (!Number.isInteger(data.ordem) || data.ordem < -2147483648 || data.ordem > 2147483647)) ||
        ('nome' in data && !String(data.nome ?? '').trim())) throw new APIError('Dados de catálogo inválidos.', 400)
      if (originalDoc?.id && 'codigo' in data && data.codigo !== originalDoc.codigo) deny('O código é permanente.')
      return data
    }] },
    fields: [
      { name: 'codigo', type: 'text', required: true, unique: true },
      { name: 'nome', type: 'text', required: true },
      { name: 'ordem', type: 'number', required: true, defaultValue: 0 },
      { name: 'ativo', type: 'checkbox', required: true, defaultValue: true },
      ...(activity ? [
        { name: 'agenda', type: 'checkbox', required: true, defaultValue: true },
        { name: 'eventos', type: 'checkbox', required: true, defaultValue: true },
      ] as const : []),
    ],
  }
}
