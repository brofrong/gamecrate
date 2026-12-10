// Идентификаторы попадают в имена контейнеров и томов, пути Docker API и пути
// scratch (`rm -rf` от root), поэтому строгий набор символов.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const isValidId = (id: string) => ID_PATTERN.test(id);
