import React, { useId } from 'react'

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string
  options: { value: string; label: string }[]
}

export const Select: React.FC<SelectProps> = ({
  label,
  options,
  className = '',
  id,
  ...props
}) => {
  const generatedId = useId()
  const controlId = id || generatedId
  return (
  <div className="space-y-1">
    {label && (
      <label htmlFor={controlId} className="block text-sm font-medium text-gray-700">{label}</label>
    )}
    <select
      id={controlId}
      className={`w-full rounded-md border border-gray-300 min-h-11 px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-blue-500 ${className}`}
      {...props}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  </div>
)
}
